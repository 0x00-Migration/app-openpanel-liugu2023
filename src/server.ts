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

function getServiceStatus() {
  return {
    phase: bootState.phase,
    message: bootState.message,
    error: bootState.error,
    startedAt: bootState.startedAt,
    readyAt: bootState.readyAt,
    dataDir: paths.dataDir,
    socketsDir: paths.socketsDir,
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
<body>
  <main class="box" role="status" aria-live="polite">
    <h1>OpenPanel 正在启动</h1>
    <p>首次启动会初始化随包的 PostgreSQL、Redis、ClickHouse 与数据库迁移，完成后自动进入控制台。</p>
    <div id="status-msg" class="msg">${bootState.message}</div>
    <div id="err-msg" class="err">${bootState.error ?? ''}</div>
  </main>
  <script>
    async function poll() {
      try {
        const res = await fetch('/_acde/status');
        const data = await res.json();
        document.getElementById('status-msg').textContent = data.message || data.phase;
        if (data.error) {
          document.getElementById('err-msg').textContent = data.error;
          return;
        }
        if (data.phase === 'ready') {
          window.location.reload();
          return;
        }
      } catch {}
      setTimeout(poll, 700);
    }
    setTimeout(poll, 700);
  </script>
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

    // Start PostgreSQL, Redis, ClickHouse in parallel (PG runs Prisma migrations once ready)
    const [pg, rd, ch] = await Promise.all([
      startPostgres(paths, update),
      startRedis(paths, update),
      startClickHouse(paths, update),
    ]);
    pgHandle = pg;
    redisHandle = rd;
    chHandle = ch;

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
  }
}

async function proxyTrackWithCapture(
  req: Request,
  targetUrl: string,
  displayPath: string
): Promise<Response> {
  const startedAt = performance.now();
  const headers = new Headers(req.headers);
  headers.delete('host');
  headers.delete('connection');
  headers.delete('keep-alive');
  headers.delete('transfer-encoding');

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const rawBodyText = hasBody ? await req.text() : '';
  let parsedReq: unknown = rawBodyText;
  if (rawBodyText) {
    try {
      parsedReq = JSON.parse(rawBodyText);
    } catch {
      // keep raw text
    }
  }

  const upstreamRes = await fetch(targetUrl, {
    method,
    headers,
    body: hasBody ? rawBodyText : undefined,
    redirect: 'manual',
  });
  const durationMs = Math.round(performance.now() - startedAt);
  const respText = await upstreamRes.text();
  let parsedResp: unknown = respText;
  try {
    parsedResp = JSON.parse(respText);
  } catch {
    // keep raw text
  }

  const summary = extractTrackSummary(parsedReq);
  recordTrackCapture({
    method,
    path: displayPath,
    clientId:
      req.headers.get('openpanel-client-id') ||
      req.headers.get('mixan-client-id') ||
      '',
    origin: req.headers.get('origin') || PUBLIC_ORIGIN,
    eventType: summary.eventType,
    eventName: summary.eventName,
    profileId: summary.profileId,
    status: upstreamRes.status,
    durationMs,
    requestBody: parsedReq,
    responseBody: parsedResp,
    error: upstreamRes.ok ? undefined : respText.slice(0, 300),
  });

  const resHeaders = new Headers(upstreamRes.headers);
  resHeaders.delete('content-encoding');
  resHeaders.delete('content-length');
  resHeaders.delete('transfer-encoding');
  return new Response(respText, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: resHeaders,
  });
}

async function proxyHttpRequest(
  req: Request,
  targetUrl: string,
  opts: { injectOverlay?: boolean } = {}
): Promise<Response> {
  const headers = new Headers(req.headers);
  headers.delete('host');
  headers.delete('connection');
  headers.delete('keep-alive');
  headers.delete('transfer-encoding');
  // Avoid compressed body when we need to inject the overlay script into HTML
  if (opts.injectOverlay) {
    headers.delete('accept-encoding');
  }

  const method = req.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const upstreamRes = await fetch(targetUrl, {
    method,
    headers,
    body: hasBody ? req.body : undefined,
    redirect: 'manual',
  });

  const resHeaders = new Headers(upstreamRes.headers);
  resHeaders.delete('content-encoding');
  resHeaders.delete('content-length');
  resHeaders.delete('transfer-encoding');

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

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: resHeaders,
  });
}

const STDIO_BRIDGE_MODE = process.argv.includes('--stdio-bridge');
if (STDIO_BRIDGE_MODE) {
  // Keep stdout exclusively for framed ACDE_RES protocol lines
  console.log = (...args: unknown[]) => console.error(...args);
}

interface WsBridgeData {
  upstreamUrl: string;
  cookie: string;
  upstream?: WebSocket;
  pending: Array<string | ArrayBuffer | Uint8Array>;
}

async function handleHttpRequest(
  req: Request,
  srv?: { upgrade: (req: Request, opts: { data: WsBridgeData }) => boolean }
): Promise<Response> {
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
    if (pathname === '/_acde/api/export/events.csv' && req.method === 'GET') {
      if (!chHandle) {
        return Response.json({ error: 'ClickHouse not ready' }, { status: 503 });
      }
      try {
        const projectId = url.searchParams.get('projectId');
        const resolvedId =
          projectId || (await listUserProjects(actionCtx)).projects[0]?.id;
        if (!resolvedId) {
          return Response.json({ error: 'No project found' }, { status: 404 });
        }
        const csv = await exportEventsCsv(chHandle.clickhouseUrl, resolvedId);
        return new Response(csv, {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="${resolvedId}-events.csv"`,
          },
        });
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 500 }
        );
      }
    }
    if (pathname === '/_acde/api/export/profiles.csv' && req.method === 'GET') {
      if (!chHandle) {
        return Response.json({ error: 'ClickHouse not ready' }, { status: 503 });
      }
      try {
        const projectId = url.searchParams.get('projectId');
        const resolvedId =
          projectId || (await listUserProjects(actionCtx)).projects[0]?.id;
        if (!resolvedId) {
          return Response.json({ error: 'No project found' }, { status: 404 });
        }
        const csv = await exportProfilesCsv(chHandle.clickhouseUrl, resolvedId);
        return new Response(csv, {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="${resolvedId}-profiles.csv"`,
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
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 500 }
        );
      }
    }

    // 5. Reverse proxy `/_api/*` (both WebSocket upgrades and HTTP) -> OpenPanel API process
    if (pathname === '/_api' || pathname.startsWith('/_api/')) {
      const stripped = pathname.slice('/_api'.length) || '/';
      const upgradeHeader = req.headers.get('upgrade');
      if (srv && upgradeHeader && upgradeHeader.toLowerCase() === 'websocket') {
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
        `${opProcs.apiBaseUrl}${stripped}${search}`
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
        `${opProcs.apiBaseUrl}${pathname}${search}`
      );
    }

  // 7. Everything else -> OpenPanel Dashboard process (with Dopame overlay script injected)
  return await proxyHttpRequest(
    req,
    `${opProcs.dashboardBaseUrl}${pathname}${search}`,
    { injectOverlay: true }
  );
}

let httpServer: { stop: (closeActive?: boolean) => void; port: number } | null =
  null;

if (STDIO_BRIDGE_MODE) {
  const FRAME_PREFIX = '\x1eACDE_RES:';
  const sendFrame = (payload: Record<string, unknown>) => {
    process.stdout.write(`${FRAME_PREFIX}${JSON.stringify(payload)}\n`);
  };

  const handleBridgeLine = async (line: string) => {
    if (!line.trim()) return;
    let msg: {
      id: number;
      method: string;
      path: string;
      headers?: Array<[string, string]>;
      bodyBase64?: string;
    };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    try {
      const headers = new Headers();
      for (const [k, v] of msg.headers ?? []) {
        try {
          headers.append(k, v);
        } catch {
          // ignore
        }
      }
      const method = (msg.method || 'GET').toUpperCase();
      const body =
        method !== 'GET' && method !== 'HEAD' && msg.bodyBase64
          ? Buffer.from(msg.bodyBase64, 'base64')
          : undefined;
      const req = new Request(`${PUBLIC_ORIGIN}${msg.path || '/'}`, {
        method,
        headers,
        body,
      });
      const res = await handleHttpRequest(req);
      const outHeaders: Array<[string, string]> = [];
      res.headers.forEach((value, key) => {
        if (key.toLowerCase() !== 'set-cookie') {
          outHeaders.push([key, value]);
        }
      });
      if (typeof res.headers.getSetCookie === 'function') {
        for (const ck of res.headers.getSetCookie()) {
          outHeaders.push(['set-cookie', ck]);
        }
      }
      const bodyBuf =
        method === 'HEAD' || res.status === 204 || res.status === 304
          ? ''
          : Buffer.from(await res.arrayBuffer()).toString('base64');
      sendFrame({
        id: msg.id,
        status: res.status,
        headers: outHeaders,
        bodyBase64: bodyBuf,
      });
    } catch (err) {
      sendFrame({
        id: msg.id,
        status: 500,
        headers: [['content-type', 'text/plain; charset=utf-8']],
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  (async () => {
    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of Bun.stdin.stream()) {
      buf += decoder.decode(chunk, { stream: true });
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        void handleBridgeLine(line);
        nl = buf.indexOf('\n');
      }
    }
    await gracefulShutdown('STDIN_EOF');
  })().catch((err) => {
    console.error('[openpanel-gateway] stdio bridge error:', err);
  });

  console.error(`[openpanel-gateway] Running in stdio-bridge mode (origin=${PUBLIC_ORIGIN})`);
} else {
  const srv = Bun.serve<WsBridgeData>({
    port: PORT,
    idleTimeout: 120,
    fetch: (req, serverInstance) => handleHttpRequest(req, serverInstance),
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
  httpServer = srv;
  console.log(`[openpanel-gateway] Listening on port ${srv.port} (origin=${PUBLIC_ORIGIN})`);
}

// Start the full bundled stack in the background so the window opens immediately
bootStack();

async function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(`[openpanel-gateway] Received ${signal}, shutting down all processes and services...`);
  try {
    httpServer?.stop(true);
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
