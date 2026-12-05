export function renderOverlayJs(): string {
  return `// Dopame OS integration layer: registers acde:actions handlers, provides in-app link opener,
// SDK testbed shortcut, bundled service health panel, and analytics snapshot export.
(async () => {
  if (window.__OPENPANEL_DOPAME_OVERLAY__) return;
  window.__OPENPANEL_DOPAME_OVERLAY__ = true;
  window.__OPENPANEL_ACTIVE_ACTIONS__ = 0;

  // 0. Dopame OS (acde-dom) Web Animations API compatibility shim:
  //    In acde-dom, Animation.prototype.startTime (and currentTime/playbackRate) may be getter-only,
  //    causing framer-motion / @number-flow/react to throw TypeError on dashboard metric cards.
  try {
    const patchAnimProto = (proto) => {
      if (!proto) return;
      for (const prop of ['startTime', 'currentTime', 'playbackRate']) {
        const desc = Object.getOwnPropertyDescriptor(proto, prop);
        if (desc && desc.configurable && !desc.set && typeof desc.get === 'function') {
          const store = new WeakMap();
          Object.defineProperty(proto, prop, {
            configurable: true,
            enumerable: Boolean(desc.enumerable),
            get() {
              return store.has(this) ? store.get(this) : desc.get.call(this);
            },
            set(v) {
              store.set(this, v);
            },
          });
        }
      }
    };
    if (typeof Animation !== 'undefined') {
      patchAnimProto(Animation.prototype);
    }
    if (typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function') {
      const origAnimate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        try {
          const anim = origAnimate.apply(this, args);
          if (anim) {
            patchAnimProto(Object.getPrototypeOf(anim));
            for (const prop of ['startTime', 'currentTime', 'playbackRate']) {
              const own = Object.getOwnPropertyDescriptor(anim, prop);
              if (own && own.configurable && !own.set && typeof own.get === 'function') {
                let val;
                let hasVal = false;
                Object.defineProperty(anim, prop, {
                  configurable: true,
                  enumerable: Boolean(own.enumerable),
                  get() { return hasVal ? val : own.get.call(this); },
                  set(v) { val = v; hasVal = true; },
                });
              }
            }
          }
          return anim;
        } catch {
          return {
            startTime: 0,
            currentTime: 0,
            playbackRate: 1,
            playState: 'finished',
            finished: Promise.resolve(),
            ready: Promise.resolve(),
            play() {},
            pause() {},
            cancel() {},
            finish() {},
            reverse() {},
            commitStyles() {},
            addEventListener() {},
            removeEventListener() {},
          };
        }
      };
    }
  } catch {
    // ignore
  }

  function sleepAbortable(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason || new DOMException('Aborted', 'AbortError'));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  // Ensures cold-start action invocations wait cleanly until PG/Redis/ClickHouse/OpenPanel are ready
  async function waitForBackendReady(call) {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      if (call?.signal?.aborted) {
        return { error: { code: 'aborted', message: 'Action was cancelled' } };
      }
      try {
        const res = await fetch('/_acde/status', { signal: call?.signal });
        const status = await res.json().catch(() => null);
        if (status?.phase === 'ready') return null;
        if (status?.phase === 'error') {
          return {
            error: {
              code: 'boot_failed',
              message: status.error || status.message || 'OpenPanel failed to start',
            },
          };
        }
        if (typeof call?.progress === 'function') {
          try {
            call.progress(0.1, status?.message || 'OpenPanel 正在启动...');
          } catch {}
        }
      } catch (err) {
        if (call?.signal?.aborted) {
          return { error: { code: 'aborted', message: 'Action was cancelled' } };
        }
      }
      try {
        await sleepAbortable(500, call?.signal);
      } catch {
        return { error: { code: 'aborted', message: 'Action was cancelled' } };
      }
    }
    return { error: { code: 'boot_timeout', message: 'Timed out waiting for OpenPanel to start' } };
  }

  async function withReadyAction(call, fn) {
    window.__OPENPANEL_ACTIVE_ACTIONS__ = (window.__OPENPANEL_ACTIVE_ACTIONS__ || 0) + 1;
    try {
      const notReady = await waitForBackendReady(call);
      if (notReady) return notReady;
      return await fn();
    } finally {
      window.__OPENPANEL_ACTIVE_ACTIONS__ = Math.max(0, (window.__OPENPANEL_ACTIVE_ACTIONS__ || 1) - 1);
    }
  }

  // 1. Register Dopame OS 总管 AI actions (acde:actions)
  const BACKEND_ACTIONS = [
    'list_projects',
    'create_project',
    'track_test_event',
    'get_realtime_stats',
    'create_funnel_report',
    'get_user_profile',
  ];

  try {
    const mod = await import('acde:actions');
    const actionsApi = mod?.actions ?? mod?.default;
    if (actionsApi && typeof actionsApi.handle === 'function') {
      // register_account runs directly in the page so better-auth sets the session cookie on http://acde.local
      actionsApi.handle('register_account', (args, call) =>
        withReadyAction(call, async () => {
          const email = typeof args?.email === 'string' ? args.email.trim() : '';
          const password = typeof args?.password === 'string' ? args.password : '';
          const firstName =
            typeof args?.firstName === 'string' && args.firstName.trim()
              ? args.firstName.trim()
              : 'OpenPanel';
          const lastName =
            typeof args?.lastName === 'string' && args.lastName.trim()
              ? args.lastName.trim()
              : 'User';
          if (!email || password.length < 8) {
            return {
              error: {
                code: 'bad_args',
                message: 'email is required and password must be at least 8 characters',
              },
            };
          }
          try {
            const signUpRes = await fetch('/_api/api/auth/sign-up/email', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              credentials: 'include',
              signal: call?.signal,
              body: JSON.stringify({
                email,
                password,
                name: firstName + ' ' + lastName,
                firstName,
                lastName,
              }),
            });
            if (signUpRes.ok) {
              const data = await signUpRes.json().catch(() => ({}));
              return {
                ok: true,
                output: {
                  signedIn: true,
                  mode: 'sign_up',
                  email,
                  userId: data?.user?.id ?? '',
                },
              };
            }
            // Fallback to sign-in when the account already exists
            const signInRes = await fetch('/_api/api/auth/sign-in/email', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              credentials: 'include',
              signal: call?.signal,
              body: JSON.stringify({ email, password }),
            });
            const data = await signInRes.json().catch(() => ({}));
            if (!signInRes.ok) {
              return {
                error: {
                  code: 'auth_failed',
                  message: JSON.stringify(data || 'Sign up and sign in failed'),
                },
              };
            }
            return {
              ok: true,
              output: {
                signedIn: true,
                mode: 'sign_in',
                email,
                userId: data?.user?.id ?? '',
              },
            };
          } catch (err) {
            return { error: { code: 'network_error', message: err?.message || String(err) } };
          }
        })
      );

      for (const actionName of BACKEND_ACTIONS) {
        actionsApi.handle(actionName, (args, call) =>
          withReadyAction(call, async () => {
            try {
              const res = await fetch('/_acde/api/actions/' + encodeURIComponent(actionName), {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify(args ?? {}),
                signal: call?.signal,
              });
              const data = await res.json().catch(() => null);
              if (!res.ok || !data) {
                return { error: { code: 'http_' + res.status, message: JSON.stringify(data || 'Request failed') } };
              }
              return data;
            } catch (err) {
              return { error: { code: 'network_error', message: err?.message || String(err) } };
            }
          })
        );
      }
    }
  } catch {
    // Running outside Dopame OS (or acde:actions not yet enabled in this runtime)
  }

  // 2. Soft in-app navigation & soft-reload helpers (avoid top-level document reload which triggers acdes 1.2.3 SIGTERM)
  let softReloadSeq = 0;
  let softReloadInFlight = false;

  async function softReloadApp(targetUrl, opts) {
    if (softReloadInFlight) return;
    softReloadInFlight = true;
    closeToolSheet();
    try {
      const target = targetUrl || '/';
      const u = new URL(target, window.location.origin);
      const href = u.pathname + u.search + u.hash;

      // Prefer live TanStack Router navigation (0ms, zero double-hydration, zero SIGTERM)
      const router = window.__OPENPANEL_ROUTER__;
      const qc = window.__OPENPANEL_QUERY_CLIENT__;
      if (router && typeof router.navigate === 'function') {
        const shouldClearCache = !(opts && opts.preserveCache);
        if (shouldClearCache && qc && typeof qc.clear === 'function') {
          qc.clear();
        }
        await router.navigate({ href });
        if (shouldClearCache && typeof router.invalidate === 'function') {
          await router.invalidate();
        }
        mountToolbar();
        return;
      }

      const res = await fetch(href, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'text/html,application/xhtml+xml' },
      });
      if (!res.ok && res.status !== 404) {
        throw new Error('Failed to load ' + target + ' (HTTP ' + res.status + ')');
      }
      const html = await res.text();
      const finalUrl = res.url
        ? new URL(res.url, window.location.origin)
        : new URL(target, window.location.origin);
      const finalPath = finalUrl.pathname + finalUrl.search + finalUrl.hash;
      try {
        window.history.replaceState(null, '', finalPath);
      } catch {}

      // Reset TanStack Start hydration globals before mounting fresh SSR payload
      try { delete window.$_TSR; } catch {}
      try { delete window.__TSR_ROUTER__; } catch {}

      const doc = new DOMParser().parseFromString(html, 'text/html');
      if (doc.documentElement) {
        for (const attr of Array.from(doc.documentElement.attributes)) {
          document.documentElement.setAttribute(attr.name, attr.value);
        }
      }

      const headScripts = [];
      const bodyScripts = [];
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

      softReloadSeq += 1;
      const runSpec = (spec, host) =>
        new Promise((resolve) => {
          const s = document.createElement('script');
          if (spec.type) s.type = spec.type;
          if (spec.noModule) s.noModule = true;
          if (spec.crossOrigin) s.crossOrigin = spec.crossOrigin;
          if (spec.src) {
            // Append cache-busting query on ES module entry so the browser re-runs hydration cleanly
            const sep = spec.src.includes('?') ? '&' : '?';
            s.src = spec.type === 'module' ? spec.src + sep + '__acde_r=' + softReloadSeq : spec.src;
            s.async = false;
            s.onload = () => resolve();
            s.onerror = () => resolve();
            host.appendChild(s);
          } else {
            const raw = (spec.text || '').trim();
            if (!raw) { resolve(); return; }
            s.textContent = raw;
            host.appendChild(s);
            resolve();
          }
        });

      for (const spec of headScripts) {
        await runSpec(spec, document.head);
      }
      for (const spec of bodyScripts) {
        await runSpec(spec, document.body);
      }
      mountToolbar();
    } catch (err) {
      console.error('[dopame-overlay] softReloadApp failed:', err);
    } finally {
      softReloadInFlight = false;
    }
  }
  window.__OPENPANEL_SOFT_RELOAD__ = softReloadApp;

  // Global bubble-phase interceptor for any plain same-origin <a href="/..."> links
  // (e.g. "Create an account" -> /onboarding, "Sign in" -> /login, share links).
  // TanStack Router <Link> components call e.preventDefault() first, so this only
  // catches unintercepted native full-page link clicks that would trigger acdes 1.2.3 SIGTERM.
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const target = e.target;
    const anchor = target && target.closest ? target.closest('a[href]') : null;
    if (!anchor || anchor.hasAttribute('download')) return;
    if (anchor.closest && anchor.closest('#dopame-tool-sheet')) return;
    const rawHref = anchor.getAttribute('href') || '';
    if (
      !rawHref ||
      rawHref.startsWith('#') ||
      rawHref.startsWith('mailto:') ||
      rawHref.startsWith('tel:') ||
      rawHref.startsWith('javascript:') ||
      rawHref.startsWith('blob:') ||
      rawHref.startsWith('data:')
    ) {
      return;
    }
    try {
      const parsed = new URL(rawHref, window.location.origin);
      if (parsed.origin !== window.location.origin) return;
      // Ignore API download links
      if (parsed.pathname.startsWith('/_api/') || parsed.pathname.startsWith('/_acde/api/')) return;
      e.preventDefault();
      const dest = parsed.pathname + parsed.search + parsed.hash;
      if (parsed.pathname.startsWith('/testbed') || parsed.pathname.startsWith('/studio')) {
        void openToolSheet(dest);
      } else {
        void softReloadApp(dest, { preserveCache: true });
      }
    } catch {
      // ignore invalid URLs
    }
  });

  function softNavigateDashboard(targetPath) {
    closeToolSheet();
    try {
      const u = new URL(targetPath || '/', window.location.origin);
      const next = u.pathname + u.search + u.hash;
      if (next.startsWith('/testbed') || next.startsWith('/studio')) {
        void openToolSheet(next);
        return;
      }
      const router = window.__OPENPANEL_ROUTER__;
      if (router && typeof router.navigate === 'function') {
        void router.navigate({ href: next });
        return;
      }
      window.history.pushState(null, '', next);
      window.dispatchEvent(new PopStateEvent('popstate'));
    } catch {
      // ignore
    }
  }

  function closeToolSheet() {
    const existing = document.getElementById('dopame-tool-sheet');
    if (existing) existing.remove();
    const existingStyle = document.getElementById('dopame-tool-sheet-style');
    if (existingStyle) existingStyle.remove();
    updateToolbarLabels(null);
  }

  function updateToolbarLabels(activeTool) {
    const navLink = document.getElementById('dopame-nav-testbed');
    const studioLink = document.getElementById('dopame-nav-studio');
    const onTestbed = activeTool === 'testbed' || (!activeTool && window.location.pathname.startsWith('/testbed'));
    const onStudio = activeTool === 'studio' || (!activeTool && window.location.pathname.startsWith('/studio'));
    if (navLink) {
      navLink.textContent = onTestbed ? '返回控制台' : 'SDK 测试页';
      navLink.setAttribute('aria-label', onTestbed ? '返回 OpenPanel 控制台' : '打开内嵌 SDK 测试页');
    }
    if (studioLink) {
      studioLink.textContent = onStudio ? '返回控制台' : '扩展工具箱';
      studioLink.setAttribute('aria-label', onStudio ? '返回 OpenPanel 控制台' : '打开 Dopame 扩展工具箱（抓包重放、数据模拟、SQL 探索、多格式导出）');
    }
  }

  async function openToolSheet(toolPath) {
    const kind = toolPath.startsWith('/studio') ? 'studio' : 'testbed';
    const current = document.getElementById('dopame-tool-sheet');
    if (current && current.dataset.toolKind === kind) {
      closeToolSheet();
      return;
    }
    closeToolSheet();
    try {
      const res = await fetch(toolPath, { credentials: 'same-origin', cache: 'no-store' });
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');

      const sheet = document.createElement('div');
      sheet.id = 'dopame-tool-sheet';
      sheet.dataset.toolKind = kind;
      sheet.style.cssText = 'position:fixed;top:42px;left:0;right:0;bottom:0;z-index:2147483590;overflow:auto;background:#0b1020;color:#e6edf7;';

      // Scope tool page styles inside #dopame-tool-sheet so Dashboard CSS is untouched
      const styleTexts = [];
      for (const st of Array.from(doc.querySelectorAll('style'))) {
        styleTexts.push((st.textContent || '').replace(/(^|})\\s*body\\s*\\{/g, '$1 #dopame-tool-sheet {'));
      }
      if (styleTexts.length) {
        const sheetStyle = document.createElement('style');
        sheetStyle.id = 'dopame-tool-sheet-style';
        sheetStyle.textContent = styleTexts.join('\\n');
        document.head.appendChild(sheetStyle);
      }

      const scripts = [];
      const bodyClone = document.importNode(doc.body, true);
      for (const s of Array.from(bodyClone.querySelectorAll('script'))) {
        const src = s.getAttribute('src') || '';
        if (!src.includes('/_acde/overlay.js')) {
          scripts.push({ src, type: s.getAttribute('type') || '', text: s.textContent || '' });
        }
        s.remove();
      }
      sheet.innerHTML = bodyClone.innerHTML;

      // Intercept same-origin links inside the tool sheet so clicking them never triggers top-level reload
      sheet.addEventListener('click', (e) => {
        const anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!anchor) return;
        const href = anchor.getAttribute('href') || '';
        if (!href || href.startsWith('#') || href.startsWith('http://') || href.startsWith('https://')) {
          if (href.startsWith(window.location.origin)) {
            e.preventDefault();
            softNavigateDashboard(href);
          }
          return;
        }
        e.preventDefault();
        softNavigateDashboard(href);
      });

      document.body.appendChild(sheet);
      updateToolbarLabels(kind);

      for (const spec of scripts) {
        await new Promise((resolve) => {
          const el = document.createElement('script');
          if (spec.type) el.type = spec.type;
          if (spec.src) {
            el.src = spec.src;
            el.async = false;
            el.onload = () => resolve();
            el.onerror = () => resolve();
            sheet.appendChild(el);
          } else {
            const raw = (spec.text || '').trim();
            if (!raw) { resolve(); return; }
            el.textContent = spec.type === 'module' ? raw : '(function(){\\n' + raw + '\\n})();';
            sheet.appendChild(el);
            resolve();
          }
        });
      }
    } catch (err) {
      console.error('[dopame-overlay] Failed to open tool sheet:', err);
    }
  }

  const origOpen = window.open.bind(window);
  window.open = function (url, target, features) {
    try {
      if (typeof url === 'string' && url) {
        const parsed = new URL(url, window.location.origin);
        if (parsed.origin === window.location.origin) {
          softNavigateDashboard(parsed.pathname + parsed.search + parsed.hash);
          return window;
        }
      }
    } catch {
      // fall through
    }
    return origOpen(url, target, features);
  };

  // 3. Inject accessible Dopame OS floating toolbar & dialogs (skipped on boot splash)
  function mountToolbar() {
    if (!document.body || document.body.dataset.acdeBooting === '1' || document.getElementById('dopame-openpanel-bar')) return;

    if (!document.getElementById('dopame-overlay-style')) {
      const style = document.createElement('style');
      style.id = 'dopame-overlay-style';
      style.textContent = \`
      /* Override Tailwind v4 oklch(from ...)/color-mix tokens with explicit sRGB hex for acde-dom CPU renderer */
      :root {
        --background: #ffffff !important;
        --foreground: #0f172a !important;
        --foregroundish: #334155 !important;
        --card: #ffffff !important;
        --card-foreground: #0f172a !important;
        --popover: #ffffff !important;
        --popover-foreground: #0f172a !important;
        --primary: #0f172a !important;
        --primary-foreground: #ffffff !important;
        --secondary: #f1f5f9 !important;
        --secondary-foreground: #0f172a !important;
        --muted: #f1f5f9 !important;
        --muted-foreground: #64748b !important;
        --accent: #f1f5f9 !important;
        --accent-foreground: #0f172a !important;
        --border: #e2e8f0 !important;
        --input: #cbd5e1 !important;
        --def-100: #f8fafc !important;
        --def-200: #f1f5f9 !important;
        --def-300: #e2e8f0 !important;
        --chart-crosshair: #94a3b8 !important;
        --chart-tooltip-background: #ffffff !important;
        --chart-ring-background: #e2e8f0 !important;
      }
      html, body {
        background-color: #ffffff !important;
        color: #0f172a !important;
        margin: 0;
      }
      body:not([data-acde-booting="1"]) {
        padding-top: 42px !important;
      }
      /* Disable CSS filter/blur/ping/pulse/scroll-timeline that corrupt acde-dom CPU rendering at scroll top */
      * {
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
        filter: none !important;
      }
      .blur-3xl, .blur-2xl, .blur-xl {
        display: none !important;
      }
      .sticky-header {
        position: static !important;
        animation: none !important;
        animation-timeline: auto !important;
        background-color: #ffffff !important;
        border-bottom: 1px solid #e2e8f0 !important;
      }
      .animate-pulse, .animate-ping {
        animation: none !important;
      }
      /* Fixed left sidebar below 42px top bar + normal single top-level document scroll on the right */
      div.flex.h-screen.w-full {
        display: block !important;
        height: auto !important;
        min-height: calc(100vh - 42px) !important;
        width: 100% !important;
        overflow: visible !important;
        background-color: #ffffff !important;
      }
      div.flex.h-screen.w-full > button.fixed.z-40 {
        display: none !important;
      }
      div.flex.h-screen.w-full > div.fixed.top-0.left-0.z-40.w-72 {
        position: fixed !important;
        top: 42px !important;
        left: 0 !important;
        bottom: 0 !important;
        z-index: 40 !important;
        transform: none !important;
        translate: none !important;
        scale: none !important;
        rotate: none !important;
        transition: none !important;
        will-change: auto !important;
        contain: none !important;
        width: 224px !important;
        height: calc(100vh - 42px) !important;
        overflow-y: auto !important;
        overflow-x: hidden !important;
        background-color: #f8fafc !important;
        border-right: 1px solid #e2e8f0 !important;
        opacity: 1 !important;
        visibility: visible !important;
      }
      div.flex.h-screen.w-full > div.fixed.top-0.left-0.z-40.w-72 .hide-scrollbar {
        overflow: visible !important;
        flex: 0 0 auto !important;
      }
      div.flex.h-screen.w-full > div.fixed.top-0.left-0.z-40.w-72 a,
      div.flex.h-screen.w-full > div.fixed.top-0.left-0.z-40.w-72 button {
        color: #1e293b !important;
        opacity: 1 !important;
        visibility: visible !important;
        transition: none !important;
      }
      div.flex.h-screen.w-full > div.fixed.top-0.left-0.z-40.w-72 a[href*="supporter"],
      div.flex.h-screen.w-full > div.fixed.top-0.left-0.z-40.w-72 .pointer-events-none.bg-gradient-to-t {
        display: none !important;
      }
      div.flex.h-screen.w-full > div.flex-1 {
        padding-left: 224px !important;
        width: 100% !important;
        min-width: 0 !important;
        height: auto !important;
        overflow: visible !important;
        padding-bottom: 40px !important;
        box-sizing: border-box !important;
        background-color: #ffffff !important;
      }
      /* Top desktop bar (matches OneUptime's battle-tested acde-dom layout: always visible, crisp navigation) */
      #dopame-openpanel-bar {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        height: 42px;
        z-index: 2147483600;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 12px;
        background: #0f172a;
        border-bottom: 1px solid #334155;
        font: 13px/1.2 system-ui, -apple-system, sans-serif;
        color: #f8fafc;
        box-sizing: border-box;
      }
      #dopame-openpanel-bar .op-brand {
        font-weight: 700;
        color: #38bdf8;
        margin-right: 4px;
        letter-spacing: 0.02em;
        white-space: nowrap;
      }
      #dopame-openpanel-bar .op-spacer {
        flex: 1 1 auto;
      }
      #dopame-openpanel-bar button, #dopame-openpanel-bar a {
        border: 1px solid #334155;
        background: #1e293b;
        color: #e2e8f0;
        border-radius: 6px;
        padding: 5px 10px;
        cursor: pointer;
        text-decoration: none;
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
      }
      #dopame-openpanel-bar button:hover, #dopame-openpanel-bar a:hover {
        border-color: #38bdf8;
        background: #334155;
        color: #ffffff;
      }
      .dopame-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2147483640;
        background: rgba(2, 6, 23, 0.68);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .dopame-modal {
        width: min(520px, 92vw);
        background: #0f172a;
        color: #e6edf7;
        border: 1px solid #334155;
        border-radius: 12px;
        padding: 18px;
        font: 13px/1.5 system-ui, -apple-system, sans-serif;
      }
      .dopame-modal h3 { margin: 0 0 10px; font-size: 15px; }
      .dopame-modal input {
        width: 100%;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid #334155;
        background: #1e293b;
        color: #e6edf7;
        margin-bottom: 12px;
      }
      .dopame-modal pre {
        background: #070a10;
        border: 1px solid #1e293b;
        border-radius: 8px;
        padding: 10px;
        max-height: 240px;
        overflow: auto;
        font-size: 12px;
      }
      .dopame-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
      .dopame-modal button {
        padding: 6px 12px;
        border-radius: 8px;
        border: 1px solid #334155;
        background: #1e293b;
        color: #e6edf7;
        cursor: pointer;
        font-weight: 600;
      }
      .dopame-modal button.primary { background: #0284c7; border-color: #38bdf8; color: #fff; }
    \`;
      document.head.appendChild(style);
    }

    const bar = document.createElement('header');
    bar.id = 'dopame-openpanel-bar';
    bar.setAttribute('role', 'banner');
    bar.setAttribute('aria-label', 'OpenPanel 桌面导航栏');

    const brand = document.createElement('span');
    brand.className = 'op-brand';
    brand.textContent = 'OpenPanel';

    const getProjectBase = () => {
      const m = window.location.pathname.match(/^\\/([^/]+)\\/([^/]+)/);
      if (m && m[1] !== 'login' && m[1] !== 'onboarding' && m[1] !== 'testbed' && m[1] !== 'studio') {
        return '/' + m[1] + '/' + m[2];
      }
      return '';
    };

    const mkNavBtn = (label, ariaLabel, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.setAttribute('aria-label', ariaLabel);
      btn.addEventListener('click', onClick);
      return btn;
    };

    const backBtn = mkNavBtn('返回', '返回上一页', () => {
      closeToolSheet();
      if (window.history.length > 1) window.history.back();
    });
    const refreshBtn = mkNavBtn('刷新', '刷新当前页面', () => {
      void softReloadApp(window.location.pathname + window.location.search);
    });
    const overviewBtn = mkNavBtn('概览', '打开数据分析概览', () => {
      const base = getProjectBase();
      softNavigateDashboard(base ? base + '/' : '/');
    });
    const realtimeBtn = mkNavBtn('实时面板', '打开实时访客与事件面板', () => {
      const base = getProjectBase();
      softNavigateDashboard(base ? base + '/realtime' : '/');
    });
    const reportsBtn = mkNavBtn('仪表盘/漏斗', '打开仪表盘与漏斗报表', () => {
      const base = getProjectBase();
      softNavigateDashboard(base ? base + '/dashboards' : '/');
    });
    const profilesBtn = mkNavBtn('用户画像', '打开已识别用户画像列表', () => {
      const base = getProjectBase();
      softNavigateDashboard(base ? base + '/profiles' : '/');
    });
    const eventsBtn = mkNavBtn('事件', '打开事件明细列表', () => {
      const base = getProjectBase();
      softNavigateDashboard(base ? base + '/events' : '/');
    });

    const spacer = document.createElement('span');
    spacer.className = 'op-spacer';

    const navLink = document.createElement('button');
    navLink.type = 'button';
    navLink.id = 'dopame-nav-testbed';
    navLink.addEventListener('click', () => {
      if (window.location.pathname.startsWith('/testbed')) {
        softNavigateDashboard('/');
      } else {
        void openToolSheet('/testbed');
      }
    });

    const studioLink = document.createElement('button');
    studioLink.type = 'button';
    studioLink.id = 'dopame-nav-studio';
    studioLink.addEventListener('click', () => {
      if (window.location.pathname.startsWith('/studio')) {
        softNavigateDashboard('/');
      } else {
        void openToolSheet('/studio');
      }
    });

    const openLinkBtn = mkNavBtn('打开链接', '打开应用内链接或分享链接', showOpenLinkDialog);
    const statusBtn = mkNavBtn('服务状态', '查看随包服务状态与导出数据', showStatusDialog);

    bar.append(
      brand,
      backBtn,
      refreshBtn,
      overviewBtn,
      realtimeBtn,
      reportsBtn,
      profilesBtn,
      eventsBtn,
      spacer,
      navLink,
      studioLink,
      openLinkBtn,
      statusBtn
    );
    document.body.insertBefore(bar, document.body.firstChild);
    updateToolbarLabels(null);
  }
  window.__OPENPANEL_MOUNT_TOOLBAR__ = mountToolbar;

  function showOpenLinkDialog() {
    const backdrop = document.createElement('div');
    backdrop.className = 'dopame-modal-backdrop';
    const modal = document.createElement('div');
    modal.className = 'dopame-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', '打开应用内链接');
    modal.innerHTML = \`
      <h3>打开链接 / 分享地址</h3>
      <p style="margin:0 0 8px;color:#94a3b8;">输入 OpenPanel 路径或分享链接（例如 <code>/testbed</code> 或 <code>http://acde.local/share/...</code>）：</p>
      <input id="dopame-link-input" type="text" placeholder="/testbed 或分享链接" aria-label="目标链接地址" />
      <div class="dopame-modal-actions">
        <button type="button" id="dopame-link-cancel">取消</button>
        <button type="button" class="primary" id="dopame-link-go">前往</button>
      </div>
    \`;
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const input = modal.querySelector('#dopame-link-input');
    input.focus();
    const close = () => backdrop.remove();
    modal.querySelector('#dopame-link-cancel').addEventListener('click', close);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

    const go = () => {
      const raw = input.value.trim();
      if (!raw) return;
      try {
        const u = new URL(raw, window.location.origin);
        softNavigateDashboard(u.pathname + u.search + u.hash);
      } catch {
        softNavigateDashboard(raw.startsWith('/') ? raw : '/' + raw);
      }
      close();
    };
    modal.querySelector('#dopame-link-go').addEventListener('click', go);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); if (e.key === 'Escape') close(); });
  }

  async function showStatusDialog() {
    const backdrop = document.createElement('div');
    backdrop.className = 'dopame-modal-backdrop';
    const modal = document.createElement('div');
    modal.className = 'dopame-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', '随包服务运行状态');
    modal.innerHTML = \`
      <h3>OpenPanel 随包服务状态</h3>
      <pre id="dopame-status-pre">正在读取服务状态...</pre>
      <div id="dopame-export-msg" style="font-size:12px;color:#34d399;margin-top:6px;"></div>
      <div class="dopame-modal-actions">
        <button type="button" id="dopame-export-btn" aria-label="导出分析数据快照">导出分析快照 (JSON)</button>
        <button type="button" class="primary" id="dopame-status-close">关闭</button>
      </div>
    \`;
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const close = () => backdrop.remove();
    modal.querySelector('#dopame-status-close').addEventListener('click', close);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

    const pre = modal.querySelector('#dopame-status-pre');
    try {
      const res = await fetch('/_acde/status');
      const data = await res.json();
      pre.textContent = JSON.stringify(data, null, 2);
    } catch (err) {
      pre.textContent = '获取状态失败: ' + err.message;
    }

    modal.querySelector('#dopame-export-btn').addEventListener('click', async () => {
      const msgEl = modal.querySelector('#dopame-export-msg');
      msgEl.textContent = '正在导出...';
      try {
        const res = await fetch('/_acde/api/export');
        const text = await res.text();
        if (!res.ok) {
          msgEl.style.color = '#f87171';
          msgEl.textContent = '导出失败: ' + text;
          return;
        }
        const filename = 'openpanel-snapshot-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
        // Prefer acde:fs private storage if available, else trigger browser download
        try {
          const fsMod = await import('acde:fs');
          const acdeFs = fsMod?.fs ?? fsMod?.default;
          if (acdeFs && typeof acdeFs.writeFile === 'function') {
            await acdeFs.writeFile('private', filename, text);
            msgEl.style.color = '#34d399';
            msgEl.textContent = '已保存到应用私有目录: private/' + filename;
            return;
          }
        } catch {
          // fallback to standard download
        }
        const blob = new Blob([text], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
        msgEl.style.color = '#34d399';
        msgEl.textContent = '已触发下载: ' + filename;
      } catch (err) {
        msgEl.style.color = '#f87171';
        msgEl.textContent = '导出失败: ' + err.message;
      }
    });
  }

  // 4. Lightweight post-hydration Chinese localization for OpenPanel UI (default enabled on Dopame OS)
  const ZH_EXACT = {
    'Welcome back': '欢迎回来',
    'Sign in to your OpenPanel account.': '登录你的 OpenPanel 账号。',
    'Create an account': '创建账号',
    'Create your account': '创建你的账号',
    'Create account': '创建账号',
    'Sign in': '登录',
    'Sign up': '注册',
    'Sign out': '退出登录',
    'Log out': '退出登录',
    'New to OpenPanel?': '还没有 OpenPanel 账号？',
    'Already have an account?': '已有账号？',
    'Forgot password?': '忘记密码？',
    'First name': '名',
    'Last name': '姓',
    'Email': '邮箱',
    'Password': '密码',
    'At least 8 characters': '至少 8 位字符',
    'Continue': '继续',
    'Next': '下一步',
    'Back': '返回',
    'Skip': '跳过',
    'Cancel': '取消',
    'Save': '保存',
    'Delete': '删除',
    'Create': '创建',
    'Edit': '编辑',
    'Close': '关闭',
    'Confirm': '确认',
    'Loading...': '加载中...',
    'Overview': '概览',
    'Realtime': '实时面板',
    'Live': '实时',
    'Dashboards': '仪表盘',
    'Dashboard': '仪表盘',
    'Reports': '报表',
    'Report': '报表',
    'New report': '新建报表',
    'Create report': '创建报表',
    'New dashboard': '新建仪表盘',
    'Create dashboard': '创建仪表盘',
    'Funnel': '漏斗',
    'Funnels': '漏斗',
    'Retention': '留存',
    'Events': '事件',
    'Event': '事件',
    'Profiles': '用户画像',
    'Profile': '用户画像',
    'Identified': '已识别用户',
    'Anonymous': '匿名访客',
    'All profiles': '全部用户',
    'Cohorts': '用户分群',
    'Settings': '设置',
    'Project settings': '项目设置',
    'Organization settings': '组织设置',
    'Team': '团队',
    'Members': '成员',
    'Clients': '客户端密钥',
    'Integrations': '集成',
    'Notifications': '通知',
    'Alerts': '告警',
    'Billing': '计费',
    'Usage': '用量',
    'Visitors': '访客数',
    'Unique visitors': '独立访客',
    'Unique Visitors': '独立访客',
    'UNIQUE VISITORS': '独立访客',
    'Total visitors': '总访客数',
    'Page views': '页面浏览量',
    'Pageviews': '页面浏览量',
    'Pages per session': '单次会话页面数',
    'PAGES PER SESSION': '单次会话页面数',
    'Sessions': '会话数',
    'Bounce rate': '跳出率',
    'Bounce Rate': '跳出率',
    'BOUNCE RATE': '跳出率',
    'Session duration': '平均停留时长',
    'Session Duration': '平均停留时长',
    'SESSION DURATION': '平均停留时长',
    'Revenue': '收入',
    'REVENUE': '收入',
    'Views per session': '单次会话浏览量',
    'Current visitors': '当前在线访客',
    'Online now': '当前在线',
    'Last 30 min': '最近 30 分钟',
    'Active sessions': '活跃会话',
    'Recent events': '最近事件',
    'Waiting for your first event': '等待接收第一条事件',
    'Set up tracking': '配置埋点',
    'Filters': '筛选',
    'Day': '按天',
    'Hour': '按小时',
    'Week': '按周',
    'Month': '按月',
    'Insights': '洞察',
    'Pages': '页面',
    'Groups': '分组',
    'Analytics': '数据分析',
    'Support us': '支持项目',
    'Give feedback': '反馈建议',
    'Docs': '文档',
    'Top pages': '热门页面',
    'Top referrers': '热门来源',
    'Countries': '国家/地区',
    'Browsers': '浏览器',
    'Devices': '设备',
    'Operating systems': '操作系统',
    'Create organization': '创建组织',
    'Organization name': '组织名称',
    'Create project': '创建项目',
    'Project name': '项目名称',
    'Project type': '项目类型',
    'Website': '网站',
    'Mobile app': '移动应用',
    'Backend': '后端服务',
    'Domain': '域名',
    'Add filter': '添加筛选',
    'Add breakdown': '添加维度拆解',
    'Add step': '添加步骤',
    'Today': '今天',
    'Yesterday': '昨天',
    'Last 24 hours': '最近 24 小时',
    'Last 7 days': '最近 7 天',
    'Last 30 days': '最近 30 天',
    'Last 90 days': '最近 90 天',
    'Search': '搜索',
    'Export': '导出',
    'Share': '分享',
    'Copy': '复制',
    'Copied': '已复制',
    'No data': '暂无数据',
    'No events yet': '暂无事件数据',
    'No profiles yet': '暂无用户画像',
    'or continue with email': '或使用邮箱继续',
    'Successfully signed up': '注册成功',
    'Successfully signed in': '登录成功',
    'Go to home': '返回首页',
    'Go back to home': '返回首页',
    'Page not found': '页面不存在',
    'Something went wrong': '出错了',
  };

  const ZH_PLACEHOLDERS = {
    'you@company.com': '请输入邮箱（如 demo@example.com）',
    'Your password': '请输入密码',
    'Pick a strong password': '请设置密码（至少 8 位）',
    'Search...': '搜索...',
  };

  function applyChineseLocalization() {
    if (!document.body || document.body.dataset.acdeBooting === '1') return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      if (parent.closest('#dopame-openpanel-bar, #dopame-tool-sheet, code, pre, script, style, textarea')) continue;
      const raw = node.nodeValue || '';
      const trimmed = raw.trim();
      if (!trimmed || trimmed.length > 64) continue;
      const translated = ZH_EXACT[trimmed];
      if (translated) {
        node.nodeValue = raw.replace(trimmed, translated);
      }
    }
    const inputs = document.querySelectorAll('input[placeholder], textarea[placeholder]');
    for (const el of inputs) {
      if (el.closest('#dopame-tool-sheet')) continue;
      const ph = el.getAttribute('placeholder');
      if (ph && ZH_PLACEHOLDERS[ph]) {
        el.setAttribute('placeholder', ZH_PLACEHOLDERS[ph]);
      }
    }
  }

  let zhTimer = null;
  function scheduleLocalization() {
    if (zhTimer) return;
    zhTimer = setTimeout(() => {
      zhTimer = null;
      try { applyChineseLocalization(); } catch {}
    }, 120);
  }

  // Keep toolbar mounted even if React 19 initial document hydration reconciles document.body,
  // and keep UI localized after SPA route transitions.
  function ensureOverlayUi() {
    if (!document.body || document.body.dataset.acdeBooting === '1') return;
    if (!document.getElementById('dopame-openpanel-bar')) {
      mountToolbar();
    }
    scheduleLocalization();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(ensureOverlayUi, 350), { once: true });
  } else {
    setTimeout(ensureOverlayUi, 350);
  }

  let lastLocalizedPath = '';
  setInterval(() => {
    if (!document.body || document.body.dataset.acdeBooting === '1') return;
    if (!document.getElementById('dopame-openpanel-bar')) {
      mountToolbar();
    }
    const curPath = window.location.pathname + window.location.search;
    if (curPath !== lastLocalizedPath) {
      lastLocalizedPath = curPath;
      scheduleLocalization();
      setTimeout(scheduleLocalization, 700);
    }
  }, 1000);
})();
`;
}
