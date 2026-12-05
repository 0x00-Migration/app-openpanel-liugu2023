import fs from 'node:fs';
import { executeAction, exportProjectSnapshot, listUserProjects } from './actions-api';
import { renderOverlayJs } from './dopame-overlay';
import { runDemoSeeder, type SeedPreset } from './features/demo-seeder';
import {
  clearTrackCaptures,
  extractTrackSummary,
  listTrackCaptures,
  recordTrackCapture,
  replayTrackCapture,
} from './features/event-inspector';
import { exportEventsCsv, exportProfilesCsv } from './features/exporter';
import { getSqlTemplates, runReadOnlySql } from './features/sql-playground';
import {
  type OpenPanelProcesses,
  startOpenPanelProcesses,
} from './processes/supervisor';
import {
  ensureRuntimeExtracted,
  loadOrCreateSecrets,
  resolveRuntimePaths,
} from './runtime-paths';
import { type ClickHouseHandle, startClickHouse } from './services/clickhouse';
import { type PostgresHandle, startPostgres } from './services/postgres';
import { type RedisHandle, startRedis } from './services/redis';
import { renderStudioHtml } from './studio';
import { renderTestbedHtml } from './testbed';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_ORIGIN = process.env.OPENPANEL_PUBLIC_ORIGIN || 'http://acde.local';
const OVERLAY_SCRIPT_TAG = '<script type="module" src="/_acde/overlay.js"></script>';

interface BootState {
  phase: 'booting' | 'ready' | 'error';
  message: string;
  error?: string;
  startedAt: string;
  readyAt?: string;
}

const bootState: BootState = {
  phase: 'booting',
  message: '正在启动 OpenPanel 随包服务...',
  startedAt: new Date().toISOString(),
};

const paths = resolveRuntimePaths();
let pgHandle: PostgresHandle | null = null;
let redisHandle: RedisHandle | null = null;
let chHandle: ClickHouseHandle | null = null;
let opProcs: OpenPanelProcesses | null = null;
let shuttingDown = false;
const recentApiErrors: Array<{ at: string; path: string; status: number; body: string }> = [];

function recordApiError(reqPath: string, status: number, body: string) {
  recentApiErrors.unshift({
    at: new Date().toISOString(),
    path: reqPath,
    status,
    body: body.slice(0, 400),
  });
  if (recentApiErrors.length > 10) recentApiErrors.length = 10;
}

function getServiceStatus() {
  return {
    phase: bootState.phase,
    message: bootState.message,
    error: bootState.error,
    startedAt: bootState.startedAt,
    readyAt: bootState.readyAt,
    dataDir: paths.dataDir,
    socketsDir: paths.socketsDir,
    recentApiErrors,
    services: {
      postgres: pgHandle
        ? { status: 'running', pid: pgHandle.pid, transport: 'AF_UNIX (.s.PGSQL.5432)' }
        : { status: 'starting' },
      redis: redisHandle
        ? { status: 'running', pid: redisHandle.pid, transport: 'AF_UNIX (redis.sock)' }
        : { status: 'starting' },
      clickhouse: chHandle
        ? { status: 'running', pid: chHandle.pid, transport: `127.0.0.1:${chHandle.httpPort}` }
        : { status: 'starting' },
    },
    processes: opProcs
      ? {
          ...opProcs.getStatus(),
          apiPort: opProcs.apiPort,
          workerPort: opProcs.workerPort,
          dashboardPort: opProcs.dashboardPort,
        }
      : { api: 'starting', worker: 'starting', dashboard: 'starting' },
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function tryParseJson(text: string): unknown {
  if (!text) return '';
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function stripProxyRequestHeaders(
  incoming: Headers,
  stripAcceptEncoding = false
): Headers {
  const headers = new Headers(incoming);
  headers.delete('host');
  headers.delete('connection');
  headers.delete('keep-alive');
  headers.delete('transfer-encoding');
  if (stripAcceptEncoding) {
    headers.delete('accept-encoding');
  }
  return headers;
}

function stripProxyResponseHeaders(upstream: Headers): Headers {
  const headers = new Headers(upstream);
  headers.delete('content-encoding');
  headers.delete('content-length');
  headers.delete('transfer-encoding');
  return headers;
}

function renderBootPage(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>正在启动 OpenPanel...</title>
  <style>
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      background: #0b0f17; color: #e6edf7;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .box {
      width: min(520px, 90vw); padding: 28px; border-radius: 14px;
      background: #121826; border: 1px solid #263248;
    }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 14px; color: #93a4bd; font-size: 14px; }
    .msg { padding: 10px 12px; border-radius: 8px; background: #182132; font-size: 13px; color: #38bdf8; }
    .err { color: #f87171; white-space: pre-wrap; margin-top: 12px; font-size: 12px; }
  </style>
</head>
<body data-acde-booting="1">
  <main class="box" role="status" aria-live="polite">
    <h1>OpenPanel 正在启动</h1>
    <p>首次启动会初始化随包的 PostgreSQL、Redis、ClickHouse 与数据库迁移，完成后自动进入控制台。</p>
    <div id="status-msg" class="msg">${escapeHtml(bootState.message)}</div>
    <div id="err-msg" class="err">${escapeHtml(bootState.error ?? '')}</div>
  </main>
  <script>
    (function () {
      function loadScriptSequential(spec, host) {
        return new Promise((resolve) => {
          const s = document.createElement('script');
          if (spec.type) s.type = spec.type;
          if (spec.noModule) s.noModule = true;
          if (spec.crossOrigin) s.crossOrigin = spec.crossOrigin;
          if (spec.src) {
            s.src = spec.src;
            s.async = false;
            s.onload = () => resolve();
            s.onerror = () => resolve();
            host.appendChild(s);
          } else {
            const raw = (spec.text || '').trim();
            if (!raw) {
              resolve();
              return;
            }
            s.textContent = raw;
            host.appendChild(s);
            resolve();
          }
        });
      }

      // Soft-mount OpenPanel Dashboard directly into the top-level document via fetch +
      // history.replaceState so acdes 1.2.3 never sends SIGTERM on top-level reload/navigation.
      async function softMountApp(targetUrl) {
        const res = await fetch(targetUrl || '/', {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'text/html,application/xhtml+xml' },
        });
        if (!res.ok && res.status !== 404) {
          throw new Error('Failed to load OpenPanel UI (HTTP ' + res.status + ')');
        }
        const html = await res.text();
        const finalUrl = res.url ? new URL(res.url, window.location.origin) : new URL(targetUrl || '/', window.location.origin);
        const finalPath = finalUrl.pathname + finalUrl.search + finalUrl.hash;
        try {
          window.history.replaceState(null, '', finalPath);
        } catch {}

        const doc = new DOMParser().parseFromString(html, 'text/html');
        if (doc.documentElement) {
          for (const attr of Array.from(doc.documentElement.attributes)) {
            document.documentElement.setAttribute(attr.name, attr.value);
          }
        }

        const headScripts = [];
        const bodyScripts = [];

        // Replace head cleanly (keep overlay script & style if present)
        for (const child of Array.from(document.head.children)) {
          if (child.id === 'dopame-overlay-style') continue;
          if (child.tagName === 'SCRIPT' && (child.getAttribute('src') || '').includes('/_acde/overlay.js')) continue;
          child.remove();
        }
        if (doc.head) {
          for (const el of Array.from(doc.head.children)) {
            if (el.tagName === 'SCRIPT') {
              const srcAttr = el.getAttribute('src') || '';
              if (srcAttr.includes('/_acde/overlay.js')) continue;
              headScripts.push({
                src: srcAttr,
                type: el.getAttribute('type') || '',
                noModule: el.hasAttribute('nomodule'),
                crossOrigin: el.getAttribute('crossorigin') || '',
                text: el.textContent || '',
              });
              continue;
            }
            document.head.appendChild(document.importNode(el, true));
          }
        }
        if (doc.title) document.title = doc.title;

        // Replace body cleanly so TanStack Start hydrates document directly
        document.body.removeAttribute('data-acde-booting');
        if (doc.body) {
          for (const attr of Array.from(document.body.attributes)) {
            document.body.setAttribute(attr.name, attr.value);
          }
          const bodyClone = document.importNode(doc.body, true);
          for (const el of Array.from(bodyClone.querySelectorAll('script'))) {
            const srcAttr = el.getAttribute('src') || '';
            if (!srcAttr.includes('/_acde/overlay.js')) {
              bodyScripts.push({
                src: srcAttr,
                type: el.getAttribute('type') || '',
                noModule: el.hasAttribute('nomodule'),
                crossOrigin: el.getAttribute('crossorigin') || '',
                text: el.textContent || '',
              });
            }
            el.remove();
          }
          document.body.innerHTML = bodyClone.innerHTML;
        }

        for (const spec of headScripts) {
          await loadScriptSequential(spec, document.head);
        }
        for (const spec of bodyScripts) {
          await loadScriptSequential(spec, document.body);
        }
        if (typeof window.__OPENPANEL_MOUNT_TOOLBAR__ === 'function') {
          window.__OPENPANEL_MOUNT_TOOLBAR__();
        }
      }

      async function poll() {
        try {
          const res = await fetch('/_acde/status', { cache: 'no-store' });
          const data = await res.json();
          const msgEl = document.getElementById('status-msg');
          if (msgEl) msgEl.textContent = data.message || data.phase;
          const errEl = document.getElementById('err-msg');
          if (data.error) {
            if (errEl) errEl.textContent = data.error;
            return;
          }
          if (errEl) errEl.textContent = '';
          if (data.phase === 'ready') {
            if (!window.__OPENPANEL_ACTIVE_ACTIONS__) {
              await softMountApp(window.location.pathname + window.location.search + window.location.hash);
              return;
            }
          }
        } catch (err) {
          const errEl = document.getElementById('err-msg');
          if (errEl && err && err.message) {
            errEl.textContent = err.message;
          }
        }
        setTimeout(poll, 700);
      }
      setTimeout(poll, 700);
    })();
  </script>
  ${OVERLAY_SCRIPT_TAG}
</body>
</html>`;
}

async function bootStack() {
  try {
    const secrets = loadOrCreateSecrets(paths.dataDir);
    const update = (msg: string) => {
      bootState.message = msg;
      console.log(`[openpanel-boot] ${msg}`);
    };

    // On first launch, unpack the bundled .tar.gz archives into $ACDE_APP_DATA/.runtime/<buildId>
    await ensureRuntimeExtracted(paths, update);

    // Start PostgreSQL, Redis, ClickHouse in parallel (assign each handle immediately
    // so partial boot failures still clean up on shutdown)
    const [pg, rd, ch] = await Promise.all([
      startPostgres(paths, update).then((h) => (pgHandle = h)),
      startRedis(paths, update).then((h) => (redisHandle = h)),
      startClickHouse(paths, update).then((h) => (chHandle = h)),
    ]);

    opProcs = await startOpenPanelProcesses({
      paths,
      secrets,
      databaseUrl: pg.databaseUrl,
      redisUrl: rd.redisUrl,
      clickhouseUrl: ch.clickhouseUrl,
      publicOrigin: PUBLIC_ORIGIN,
      onStatus: update,
    });

    bootState.phase = 'ready';
    bootState.message = 'OpenPanel 已就绪';
    bootState.readyAt = new Date().toISOString();
    console.log('[openpanel-boot] All services and processes ready.');
  } catch (err) {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    bootState.phase = 'error';
    bootState.message = '启动失败';
    bootState.error = message;
    console.error('[openpanel-boot] Boot failed:', message);
    await Promise.allSettled([
      opProcs?.stop(),
      chHandle?.stop(),
      pgHandle?.stop(),
      redisHandle?.stop(),
    ]);
  }
}

async function proxyTrackWithCapture(
  req: Request,
  targetUrl: string,
  displayPath: string
): Promise<Response> {
  const startedAt = performance.now();
  const incomingOrigin = req.headers.get('origin');
  const headers = stripProxyRequestHeaders(req.headers);
  if (incomingOrigin) {
    headers.set('origin', PUBLIC_ORIGIN);
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const rawBodyText = hasBody ? await req.text() : '';
  const parsedReq = tryParseJson(rawBodyText);

  const upstreamRes = await fetch(targetUrl, {
    method,
    headers,
    body: hasBody ? rawBodyText : undefined,
    redirect: 'manual',
  });
  const durationMs = Math.round(performance.now() - startedAt);
  const respText = await upstreamRes.text();
  const parsedResp = tryParseJson(respText);

  const summary = extractTrackSummary(parsedReq);
  recordTrackCapture({
    method,
    path: displayPath,
    clientId:
      req.headers.get('openpanel-client-id') ||
      req.headers.get('mixan-client-id') ||
      '',
    origin: incomingOrigin || PUBLIC_ORIGIN,
    eventType: summary.eventType,
    eventName: summary.eventName,
    profileId: summary.profileId,
    status: upstreamRes.status,
    durationMs,
    requestBody: parsedReq,
    responseBody: parsedResp,
    error: upstreamRes.ok ? undefined : respText.slice(0, 300),
  });

  const resHeaders = stripProxyResponseHeaders(upstreamRes.headers);
  if (incomingOrigin && resHeaders.has('access-control-allow-origin')) {
    resHeaders.set('access-control-allow-origin', incomingOrigin);
  }
  return new Response(respText, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: resHeaders,
  });
}

function rewriteHardNavigationsInJs(code: string): string {
  // 1. Expose OpenPanel's TanStack Router & QueryClient on window when getRouter() runs
  //    so soft navigation uses the live SPA router (0ms, zero double-hydration, zero SIGTERM).
  // 2. Replace same-origin top-level window.location reloads/redirects inside OpenPanel's
  //    auth, onboarding, logout, and share chunks with window.__OPENPANEL_SOFT_RELOAD__.
  return code
    .replace(
      /return ([$\w]+)\(\{router:([$\w]+),queryClient:([$\w]+)\.queryClient\}\),\2\}/,
      'return $1({router:$2,queryClient:$3.queryClient}),(typeof window!=="undefined"&&(window.__OPENPANEL_ROUTER__=$2,window.__OPENPANEL_QUERY_CLIENT__=$3.queryClient)),$2}'
    )
    .replaceAll('window.location.href="/"', 'window.__OPENPANEL_SOFT_RELOAD__("/")')
    .replaceAll("window.location.href='/'", "window.__OPENPANEL_SOFT_RELOAD__('/')")
    .replaceAll('window.location.href="/verify"', 'window.__OPENPANEL_SOFT_RELOAD__("/verify")')
    .replaceAll('window.location.assign("/login")', 'window.__OPENPANEL_SOFT_RELOAD__("/login")')
    .replaceAll(
      'window.location.reload()',
      'window.__OPENPANEL_SOFT_RELOAD__(window.location.pathname+window.location.search)'
    );
}

async function proxyHttpRequest(
  req: Request,
  targetUrl: string,
  opts: { injectOverlay?: boolean; rewriteJs?: boolean; normalizeOrigin?: boolean } = {}
): Promise<Response> {
  // Avoid compressed body when we need to inject the overlay script or rewrite JS navigations
  const needsTransform = Boolean(opts.injectOverlay || opts.rewriteJs);
  const incomingOrigin = req.headers.get('origin');
  const headers = stripProxyRequestHeaders(req.headers, needsTransform);
  if (opts.normalizeOrigin) {
    if (incomingOrigin) {
      headers.set('origin', PUBLIC_ORIGIN);
    }
    const incomingReferer = headers.get('referer');
    if (incomingReferer) {
      try {
        const refUrl = new URL(incomingReferer);
        headers.set('referer', `${PUBLIC_ORIGIN}${refUrl.pathname}${refUrl.search}`);
      } catch {
        // keep as-is
      }
    }
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const upstreamRes = await fetch(targetUrl, {
    method,
    headers,
    body: hasBody ? req.body : undefined,
    redirect: 'manual',
  });

  const resHeaders = stripProxyResponseHeaders(upstreamRes.headers);
  if (opts.normalizeOrigin && incomingOrigin && resHeaders.has('access-control-allow-origin')) {
    resHeaders.set('access-control-allow-origin', incomingOrigin);
  }
  if (opts.normalizeOrigin && upstreamRes.status >= 400) {
    const errText = await upstreamRes.text();
    recordApiError(new URL(req.url).pathname, upstreamRes.status, errText);
    return new Response(errText, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: resHeaders,
    });
  }

  // Rewrite any internal localhost Location redirects back to same-origin paths
  const location = resHeaders.get('location');
  if (location && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(location)) {
    try {
      const u = new URL(location);
      resHeaders.set('location', `${u.pathname}${u.search}${u.hash}`);
    } catch {
      // keep as-is
    }
  }

  const contentType = resHeaders.get('content-type') || '';
  if (opts.injectOverlay && contentType.includes('text/html')) {
    let html = await upstreamRes.text();
    if (!html.includes('/_acde/overlay.js')) {
      if (html.includes('</body>')) {
        html = html.replace('</body>', `${OVERLAY_SCRIPT_TAG}</body>`);
      } else {
        html += OVERLAY_SCRIPT_TAG;
      }
    }
    return new Response(html, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: resHeaders,
    });
  }

  if (opts.rewriteJs && contentType.includes('javascript')) {
    const js = rewriteHardNavigationsInJs(await upstreamRes.text());
    resHeaders.set('cache-control', 'no-store');
    return new Response(js, {
      status: upstreamRes.status,
      statusText: upstreamRes.statusText,
      headers: resHeaders,
    });
  }

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: resHeaders,
  });
}

interface WsBridgeData {
  upstreamUrl: string;
  cookie: string;
  upstream?: WebSocket;
  pending: Array<string | ArrayBuffer | Uint8Array>;
}

const server = Bun.serve<WsBridgeData>({
  port: PORT,
  idleTimeout: 120,
  async fetch(req, srv) {
    const url = new URL(req.url);
    const { pathname, search } = url;

    // 1. Always-available Dopame helper endpoints
    if (pathname === '/_acde/status') {
      return Response.json(getServiceStatus());
    }
    if (pathname === '/_acde/overlay.js') {
      return new Response(renderOverlayJs(), {
        headers: {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-cache',
        },
      });
    }
    if (pathname === '/_op-sdk/op1.js') {
      if (fs.existsSync(paths.op1ScriptPath)) {
        return new Response(Bun.file(paths.op1ScriptPath), {
          headers: { 'content-type': 'text/javascript; charset=utf-8' },
        });
      }
      return new Response('// op1.js not found', { status: 404 });
    }

    // 2. While booting, render friendly progress splash page
    if (bootState.phase !== 'ready' || !opProcs) {
      if (pathname.startsWith('/_api/') || pathname.startsWith('/_acde/api/')) {
        return Response.json(
          { error: 'OpenPanel is still starting', status: getServiceStatus() },
          { status: 503 }
        );
      }
      return new Response(renderBootPage(), {
        status: bootState.phase === 'error' ? 500 : 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }

    // 3. Built-in embedded SDK Test Page & Dopame Studio Toolbox
    if (pathname === '/testbed' || pathname === '/testbed/') {
      return new Response(renderTestbedHtml(), {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    if (pathname === '/studio' || pathname === '/studio/') {
      return new Response(renderStudioHtml(), {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }

    // 4. Dopame Actions & New Feature APIs
    const cookieHeader = req.headers.get('cookie') || '';
    const actionCtx = {
      apiBaseUrl: opProcs.apiBaseUrl,
      publicOrigin: PUBLIC_ORIGIN,
      cookieHeader,
      getServiceStatus,
    };

    if (pathname === '/_acde/api/projects' && req.method === 'GET') {
      try {
        const data = await listUserProjects(actionCtx);
        return Response.json(data);
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 401 }
        );
      }
    }

    // Feature 1: Live Event Inspector & Replay
    if (pathname === '/_acde/api/inspector' && req.method === 'GET') {
      const statusParam = url.searchParams.get('status');
      const status =
        statusParam === 'ok' || statusParam === 'error' ? statusParam : undefined;
      const searchStr = url.searchParams.get('search') || undefined;
      return Response.json({
        captures: listTrackCaptures({ status, search: searchStr }),
      });
    }
    if (pathname === '/_acde/api/inspector' && req.method === 'DELETE') {
      return Response.json(clearTrackCaptures());
    }
    if (
      pathname.startsWith('/_acde/api/inspector/') &&
      pathname.endsWith('/replay') &&
      req.method === 'POST'
    ) {
      const id = decodeURIComponent(
        pathname.slice('/_acde/api/inspector/'.length, -'/replay'.length)
      );
      try {
        const replayed = await replayTrackCapture(
          id,
          opProcs.apiBaseUrl,
          PUBLIC_ORIGIN
        );
        return Response.json(replayed);
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 404 }
        );
      }
    }

    // Feature 2: Visual Demo Journey Seeder
    if (pathname === '/_acde/api/seeder' && req.method === 'POST') {
      try {
        const body = (await req.json()) as {
          clientId?: string;
          preset?: SeedPreset;
          userCount?: number;
          conversionRate?: number;
          customSteps?: string[];
        };
        if (!body.clientId) {
          return Response.json({ error: 'clientId is required' }, { status: 400 });
        }
        const result = await runDemoSeeder(
          {
            clientId: body.clientId,
            preset:
              body.preset === 'saas' || body.preset === 'custom'
                ? body.preset
                : 'ecommerce',
            userCount: Number(body.userCount ?? 10),
            conversionRate: Number(body.conversionRate ?? 0.7),
            customSteps: Array.isArray(body.customSteps) ? body.customSteps : undefined,
          },
          opProcs.apiBaseUrl,
          PUBLIC_ORIGIN
        );
        return Response.json(result);
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 500 }
        );
      }
    }

    // Feature 3: ClickHouse Read-Only SQL Playground
    if (pathname === '/_acde/api/sql/templates' && req.method === 'GET') {
      const projectId = url.searchParams.get('projectId') || '';
      return Response.json({ templates: getSqlTemplates(projectId) });
    }
    if (pathname === '/_acde/api/sql/query' && req.method === 'POST') {
      if (!chHandle) {
        return Response.json({ error: 'ClickHouse not ready' }, { status: 503 });
      }
      try {
        const body = (await req.json()) as { sql?: string };
        const result = await runReadOnlySql(
          chHandle.clickhouseUrl,
          String(body.sql ?? '')
        );
        return Response.json(result);
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 400 }
        );
      }
    }

    // Feature 4: Multi-Format Offline Analytics Exporter (CSV & JSON)
    const csvExporters: Record<
      string,
      { suffix: string; run: (chUrl: string, projectId: string) => Promise<string> }
    > = {
      '/_acde/api/export/events.csv': { suffix: 'events', run: exportEventsCsv },
      '/_acde/api/export/profiles.csv': { suffix: 'profiles', run: exportProfilesCsv },
    };
    const csvExporter = req.method === 'GET' ? csvExporters[pathname] : undefined;
    if (csvExporter) {
      if (!chHandle) {
        return Response.json({ error: 'ClickHouse not ready' }, { status: 503 });
      }
      try {
        const resolvedId =
          url.searchParams.get('projectId') ||
          (await listUserProjects(actionCtx)).projects[0]?.id;
        if (!resolvedId) {
          return Response.json({ error: 'No project found' }, { status: 404 });
        }
        const csv = await csvExporter.run(chHandle.clickhouseUrl, resolvedId);
        return new Response(csv, {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="${resolvedId}-${csvExporter.suffix}.csv"`,
          },
        });
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 500 }
        );
      }
    }

    if (pathname.startsWith('/_acde/api/actions/') && req.method === 'POST') {
      const actionName = decodeURIComponent(
        pathname.slice('/_acde/api/actions/'.length)
      );
      const args = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await executeAction(actionName, args, actionCtx);
      return Response.json(result);
    }

    if (pathname === '/_acde/api/export' && req.method === 'GET') {
      try {
        const projectId = url.searchParams.get('projectId') || undefined;
        const snapshot = await exportProjectSnapshot(actionCtx, projectId);
        return Response.json(snapshot);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('401') || msg.includes('Not authenticated') || msg.includes('UNAUTHORIZED')) {
          return Response.json({
            exportedAt: new Date().toISOString(),
            signedIn: false,
            serviceStatus: getServiceStatus(),
            note: '当前尚未登录 OpenPanel，本次导出包含随包服务状态；登录并创建项目后再次导出即可包含项目、实时统计与用户画像数据。',
          });
        }
        return Response.json({ error: msg }, { status: 500 });
      }
    }

    // 5. Reverse proxy `/_api/*` (both WebSocket upgrades and HTTP) -> OpenPanel API process
    if (pathname === '/_api' || pathname.startsWith('/_api/')) {
      const stripped = pathname.slice('/_api'.length) || '/';
      const upgradeHeader = req.headers.get('upgrade');
      if (upgradeHeader && upgradeHeader.toLowerCase() === 'websocket') {
        const upstreamUrl = `ws://127.0.0.1:${opProcs.apiPort}${stripped}${search}`;
        const upgraded = srv.upgrade(req, {
          data: {
            upstreamUrl,
            cookie: cookieHeader,
            pending: [],
          },
        });
        if (upgraded) {
          return undefined as unknown as Response;
        }
        return new Response('WebSocket upgrade failed', { status: 400 });
      }
      if (stripped === '/track' && req.method.toUpperCase() === 'POST') {
        return await proxyTrackWithCapture(
          req,
          `${opProcs.apiBaseUrl}${stripped}${search}`,
          '/_api/track'
        );
      }
      return await proxyHttpRequest(
        req,
        `${opProcs.apiBaseUrl}${stripped}${search}`,
        { normalizeOrigin: true }
      );
    }

    // 6. Convenience direct `/track` alias (for SDKs hitting origin root)
    if (pathname === '/track' || pathname.startsWith('/track/')) {
      if (pathname === '/track' && req.method.toUpperCase() === 'POST') {
        return await proxyTrackWithCapture(
          req,
          `${opProcs.apiBaseUrl}${pathname}${search}`,
          '/track'
        );
      }
      return await proxyHttpRequest(
        req,
        `${opProcs.apiBaseUrl}${pathname}${search}`,
        { normalizeOrigin: true }
      );
    }

    // 7. Everything else -> OpenPanel Dashboard process (with Dopame overlay & soft-nav JS rewrite)
    const isAssetJs = pathname.startsWith('/assets/') && pathname.endsWith('.js');
    const cleanSearch = isAssetJs && search.includes('__acde_r=') ? '' : search;
    return await proxyHttpRequest(
      req,
      `${opProcs.dashboardBaseUrl}${pathname}${cleanSearch}`,
      { injectOverlay: true, rewriteJs: isAssetJs }
    );
  },
  websocket: {
    open(ws) {
      const { upstreamUrl, cookie } = ws.data;
      const upstream = new WebSocket(upstreamUrl, {
        headers: cookie ? { cookie } : undefined,
      } as unknown as string[]);
      ws.data.upstream = upstream;

      upstream.addEventListener('open', () => {
        for (const msg of ws.data.pending) {
          upstream.send(msg);
        }
        ws.data.pending = [];
      });
      upstream.addEventListener('message', (ev) => {
        try {
          ws.send(ev.data as string | ArrayBuffer);
        } catch {
          // client already closed
        }
      });
      upstream.addEventListener('close', () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      });
      upstream.addEventListener('error', () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      });
    },
    message(ws, msg) {
      const upstream = ws.data.upstream;
      if (upstream && upstream.readyState === WebSocket.OPEN) {
        upstream.send(msg as string | ArrayBuffer);
      } else {
        ws.data.pending.push(msg as string | Uint8Array);
      }
    },
    close(ws) {
      try {
        ws.data.upstream?.close();
      } catch {
        // ignore
      }
    },
  },
});

console.log(`[openpanel-gateway] Listening on port ${server.port} (origin=${PUBLIC_ORIGIN})`);

// Start the full bundled stack in the background so the window opens immediately
bootStack();

async function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[openpanel-gateway] Received ${signal}, shutting down all processes and services...`);
  try {
    server.stop(true);
  } catch {
    // ignore
  }
  await Promise.allSettled([
    opProcs?.stop(),
  ]);
  await Promise.allSettled([
    chHandle?.stop(),
    pgHandle?.stop(),
    redisHandle?.stop(),
  ]);
  process.exit(0);
}

process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
