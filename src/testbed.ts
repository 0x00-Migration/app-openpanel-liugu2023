export function renderTestbedHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenPanel SDK 测试页 · Dopame OS</title>
  <style>
    :root {
      --bg: #0b0f17;
      --panel: #121826;
      --panel-2: #182132;
      --border: #263248;
      --text: #e6edf7;
      --muted: #93a4bd;
      --accent: #38bdf8;
      --green: #34d399;
      --amber: #fbbf24;
      --danger: #f87171;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 14px 24px;
      border-bottom: 1px solid var(--border);
      background: var(--panel);
      position: sticky;
      top: 0;
      z-index: 10;
    }
    header h1 { margin: 0; font-size: 18px; display: flex; align-items: center; gap: 10px; }
    .badge { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: rgba(56,189,248,0.16); color: var(--accent); border: 1px solid rgba(56,189,248,0.35); }
    nav { display: flex; gap: 8px; flex-wrap: wrap; }
    main { max-width: 1120px; margin: 0 auto; padding: 22px 24px 80px; display: grid; gap: 18px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 18px; }
    section.card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px;
    }
    section.card h2 { margin: 0 0 8px; font-size: 16px; }
    .muted { color: var(--muted); font-size: 13px; margin: 0 0 12px; }
    label { display: block; font-size: 13px; color: var(--muted); margin-bottom: 4px; }
    input, select, textarea {
      width: 100%;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--panel-2);
      color: var(--text);
      font-size: 14px;
      margin-bottom: 10px;
    }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
    button, a.btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 8px 14px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--panel-2);
      color: var(--text);
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
    }
    button:hover, a.btn:hover { border-color: var(--accent); }
    button.primary { background: #0284c7; border-color: #38bdf8; color: #fff; }
    button.primary:hover { background: #0369a1; }
    button.success { background: #059669; border-color: #34d399; color: #fff; }
    button.success:hover { background: #047857; }
    .status-banner {
      padding: 10px 14px;
      border-radius: 8px;
      font-size: 13px;
      border: 1px solid var(--border);
      background: var(--panel-2);
    }
    .status-banner.ok { border-color: rgba(52,211,153,0.45); color: var(--green); }
    .status-banner.err { border-color: rgba(248,113,113,0.45); color: var(--danger); }
    #event-log {
      max-height: 280px;
      overflow: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      background: #070a10;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px;
      margin: 0;
      white-space: pre-wrap;
    }
  </style>
</head>
<body>
  <header>
    <h1>
      <span>OpenPanel SDK 测试页</span>
      <span class="badge">内嵌 op1.js</span>
    </h1>
    <nav aria-label="快捷导航">
      <a class="btn" href="/" aria-label="返回 OpenPanel 控制台">← 返回控制台</a>
      <a class="btn" id="link-realtime" href="/" aria-label="前往实时面板">实时面板</a>
      <a class="btn" id="link-reports" href="/" aria-label="前往报表与漏斗">漏斗报表</a>
      <a class="btn" id="link-profiles" href="/" aria-label="前往用户画像">用户画像</a>
    </nav>
  </header>

  <main>
    <section class="card" aria-label="SDK 连接配置">
      <h2>1. 选择项目并初始化 OpenPanel Web SDK</h2>
      <p class="muted">本页内嵌 OpenPanel 官方 Web SDK（<code>op1.js</code>），通过同源 <code>/_api/track</code> 直接上报到当前应用的 API → Redis → Worker → ClickHouse 管线。</p>
      <div class="row">
        <div>
          <label for="project-select">已登录账号下的项目</label>
          <select id="project-select" aria-label="选择测试项目">
            <option value="">正在加载项目列表...</option>
          </select>
        </div>
        <div>
          <label for="client-id-input">Client ID（自动填充，也可手动粘贴）</label>
          <input id="client-id-input" type="text" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" aria-label="Client ID" />
        </div>
      </div>
      <div class="actions">
        <button type="button" class="primary" id="btn-init-sdk" aria-label="初始化 SDK">初始化 SDK</button>
        <button type="button" id="btn-refresh-projects" aria-label="刷新项目列表">刷新项目列表</button>
      </div>
      <div id="sdk-status" class="status-banner" role="status" style="margin-top: 10px;">等待初始化 SDK...</div>
    </section>

    <div class="grid">
      <section class="card" aria-label="事件上报与实时面板测试">
        <h2>2. 上报页面访问与自定义事件</h2>
        <p class="muted">触发后约 1 秒内刷新 ClickHouse，在「实时面板」和「事件列表」可见。</p>
        <label for="pageview-path">页面路径 (__path)</label>
        <input id="pageview-path" type="text" value="/pricing" aria-label="页面路径" />
        <div class="actions" style="margin-bottom: 14px;">
          <button type="button" class="primary" id="btn-track-pageview" aria-label="上报页面访问事件">上报页面访问 (screen_view)</button>
        </div>

        <label for="custom-event-name">自定义事件名</label>
        <input id="custom-event-name" type="text" value="button_clicked" aria-label="自定义事件名" />
        <label for="custom-event-props">事件属性 (JSON)</label>
        <textarea id="custom-event-props" rows="2" aria-label="事件属性 JSON">{"plan": "pro", "source": "dopame-testbed"}</textarea>
        <div class="actions">
          <button type="button" class="primary" id="btn-track-custom" aria-label="上报自定义事件">上报自定义事件</button>
        </div>
      </section>

      <section class="card" aria-label="两步漏斗事件模拟">
        <h2>3. 两步漏斗事件模拟</h2>
        <p class="muted">依次触发漏斗第 1 步与第 2 步事件，用于在 OpenPanel 中创建并验证两步漏斗报表。</p>
        <div class="row">
          <div>
            <label for="funnel-step1">第 1 步事件名</label>
            <input id="funnel-step1" type="text" value="view_product" aria-label="漏斗第1步事件名" />
          </div>
          <div>
            <label for="funnel-step2">第 2 步事件名</label>
            <input id="funnel-step2" type="text" value="checkout_completed" aria-label="漏斗第2步事件名" />
          </div>
        </div>
        <div class="actions">
          <button type="button" id="btn-funnel-step1" aria-label="触发漏斗第1步">触发第 1 步</button>
          <button type="button" id="btn-funnel-step2" aria-label="触发漏斗第2步">触发第 2 步</button>
          <button type="button" class="success" id="btn-funnel-both" aria-label="一键完成两步漏斗上报">一键上报两步完整旅程</button>
        </div>
      </section>
    </div>

    <section class="card" aria-label="用户画像识别测试">
      <h2>4. 识别用户画像 (identify)</h2>
      <p class="muted">通过 SDK 的 <code>identify</code> 创建或更新用户画像，随后可在 OpenPanel「Profiles / 用户画像」中查看该用户的属性、会话与事件时间线。</p>
      <div class="row">
        <div>
          <label for="profile-id">用户 ID (profileId)</label>
          <input id="profile-id" type="text" value="user_alice_001" aria-label="用户 ID" />
        </div>
        <div>
          <label for="profile-email">邮箱 (email)</label>
          <input id="profile-email" type="email" value="alice@example.com" aria-label="用户邮箱" />
        </div>
      </div>
      <div class="row">
        <div>
          <label for="profile-first">名 (firstName)</label>
          <input id="profile-first" type="text" value="Alice" aria-label="用户名字" />
        </div>
        <div>
          <label for="profile-last">姓 (lastName)</label>
          <input id="profile-last" type="text" value="Chen" aria-label="用户姓氏" />
        </div>
      </div>
      <label for="profile-props">自定义画像属性 (JSON)</label>
      <input id="profile-props" type="text" value='{"plan":"pro","company":"Dopame Labs","role":"Product Manager"}' aria-label="画像属性 JSON" />
      <div class="actions">
        <button type="button" class="success" id="btn-identify" aria-label="提交用户画像识别">识别用户画像 (identify)</button>
        <button type="button" id="btn-increment" aria-label="增加登录计数属性">画像计数 +1 (logins)</button>
      </div>
    </section>

    <section class="card" aria-label="实时上报日志">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
        <h2 style="margin:0;">上报日志</h2>
        <button type="button" id="btn-clear-log" aria-label="清空上报日志">清空日志</button>
      </div>
      <pre id="event-log" role="log" aria-live="polite">准备就绪。</pre>
    </section>
  </main>

  <script type="module">
    const projectSelect = document.getElementById('project-select');
    const clientIdInput = document.getElementById('client-id-input');
    const sdkStatus = document.getElementById('sdk-status');
    const eventLog = document.getElementById('event-log');
    const linkRealtime = document.getElementById('link-realtime');
    const linkReports = document.getElementById('link-reports');
    const linkProfiles = document.getElementById('link-profiles');

    let projects = [];
    let currentClientId = '';
    let sdkReadyPromise = null;

    function escapeHtml(text) {
      return String(text ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
    }

    function log(msg, detail) {
      const ts = new Date().toLocaleTimeString();
      const line = '[' + ts + '] ' + msg + (detail ? ' ' + JSON.stringify(detail) : '');
      eventLog.textContent = line + '\\n' + eventLog.textContent;
    }

    function setStatus(text, kind) {
      sdkStatus.textContent = text;
      sdkStatus.className = 'status-banner' + (kind ? ' ' + kind : '');
    }

    function updateNavLinks(proj) {
      if (!proj) return;
      const base = '/' + proj.organizationId + '/' + proj.id;
      linkRealtime.href = base + '/realtime';
      linkReports.href = base + '/dashboards';
      linkProfiles.href = base + '/profiles/identified';
    }

    function initSdk(clientId) {
      const id = (clientId || '').trim();
      if (!id) {
        setStatus('请先选择一个项目或填写有效的 Client ID。', 'err');
        sdkReadyPromise = null;
        return Promise.resolve(false);
      }
      currentClientId = id;
      clientIdInput.value = id;

      // Remove any previous op1.js script so switching projects re-instantiates window.openpanel cleanly
      for (const old of document.querySelectorAll('script[data-op1-sdk="1"]')) {
        old.remove();
      }
      delete window.openpanel;
      window.op = function () {
        (window.op.q = window.op.q || []).push(arguments);
      };
      window.op('init', {
        clientId: id,
        apiUrl: window.location.origin + '/_api',
        trackScreenViews: false,
        trackOutgoingLinks: false,
        trackAttributes: true,
      });

      setStatus('正在加载并初始化官方 op1.js SDK...', '');
      sdkReadyPromise = new Promise((resolve) => {
        const script = document.createElement('script');
        script.src = '/_op-sdk/op1.js?v=' + Date.now();
        script.dataset.op1Sdk = '1';
        script.onload = () => {
          if (window.openpanel && typeof window.openpanel.track === 'function') {
            setStatus(
              '官方 op1.js SDK 已就绪 (clientId: ' + id + ', apiUrl: ' + window.location.origin + '/_api)',
              'ok'
            );
            log('op1.js SDK initialized', { clientId: id, sdk: 'web' });
            resolve(true);
          } else {
            setStatus('op1.js 加载完成，但未检测到 window.openpanel 实例。', 'err');
            log('ERROR op1.js init failed', { clientId: id });
            resolve(false);
          }
        };
        script.onerror = () => {
          setStatus('加载 /_op-sdk/op1.js 失败。', 'err');
          log('ERROR failed to load /_op-sdk/op1.js');
          resolve(false);
        };
        document.head.appendChild(script);
      });
      return sdkReadyPromise;
    }

    async function ensureSdkReady() {
      const inputId = clientIdInput.value.trim();
      if (window.openpanel && currentClientId && (!inputId || inputId === currentClientId)) {
        return true;
      }
      if (sdkReadyPromise && (!inputId || inputId === currentClientId)) {
        const ok = await sdkReadyPromise;
        if (ok && window.openpanel) return true;
      }
      return await initSdk(inputId || currentClientId);
    }

    async function runSdkCall(type, fn, payloadSummary) {
      const ready = await ensureSdkReady();
      if (!ready || !window.openpanel) return null;
      try {
        const data = await fn(window.openpanel);
        if (!data) {
          setStatus('op1.js 上报失败 (' + type + ')：服务器未返回 200/202（请检查 Client ID 或项目状态）', 'err');
          log('ERROR ' + type, payloadSummary);
          return null;
        }
        setStatus('上报成功 (' + type + ', via op1.js)', 'ok');
        log('OK 200 ' + type, { payload: payloadSummary, response: data });
        return data;
      } catch (err) {
        setStatus('op1.js 上报异常: ' + (err?.message || String(err)), 'err');
        log('ERROR ' + type, { error: err?.message || String(err) });
        return null;
      }
    }

    async function loadProjects() {
      projectSelect.innerHTML = '<option value="">正在加载项目...</option>';
      try {
        const res = await fetch('/_acde/api/projects');
        if (!res.ok) {
          projectSelect.innerHTML = '<option value="">未登录（请先在控制台注册登录并建项目）</option>';
          setStatus('当前未登录，请先点击右上角「返回控制台」注册登录并新建项目，或手动填入 Client ID。', 'err');
          return;
        }
        const data = await res.json();
        projects = data.projects || [];
        if (projects.length === 0) {
          projectSelect.innerHTML = '<option value="">暂无项目（请先在控制台创建项目）</option>';
          setStatus('暂无项目，请先在控制台创建项目。', 'err');
          return;
        }
        projectSelect.innerHTML = projects
          .map(
            (p) =>
              '<option value="' +
              escapeHtml(p.id) +
              '">' +
              escapeHtml(p.organizationName) +
              ' / ' +
              escapeHtml(p.name) +
              '</option>'
          )
          .join('');
        const first = projects[0];
        updateNavLinks(first);
        if (first.clientId) {
          await initSdk(first.clientId);
        }
      } catch (err) {
        setStatus('加载项目失败: ' + err.message, 'err');
      }
    }

    projectSelect.addEventListener('change', () => {
      const p = projects.find((x) => x.id === projectSelect.value);
      if (p) {
        updateNavLinks(p);
        if (p.clientId) void initSdk(p.clientId);
      }
    });

    document.getElementById('btn-init-sdk').addEventListener('click', () => {
      void initSdk(clientIdInput.value);
    });
    document.getElementById('btn-refresh-projects').addEventListener('click', loadProjects);

    document.getElementById('btn-track-pageview').addEventListener('click', async () => {
      const pathVal = document.getElementById('pageview-path').value.trim() || '/';
      const profileId = document.getElementById('profile-id').value.trim();
      await runSdkCall(
        'track',
        (sdk) => {
          sdk.lastPath = pathVal;
          return sdk.track('screen_view', {
            source: 'dopame-testbed',
            ...(profileId ? { profileId } : {}),
          });
        },
        { name: 'screen_view', __path: pathVal, ...(profileId ? { profileId } : {}) }
      );
    });

    document.getElementById('btn-track-custom').addEventListener('click', async () => {
      const name = document.getElementById('custom-event-name').value.trim() || 'custom_event';
      let props = {};
      try {
        props = JSON.parse(document.getElementById('custom-event-props').value || '{}');
      } catch {
        setStatus('事件属性 JSON 格式无效', 'err');
        return;
      }
      const profileId = document.getElementById('profile-id').value.trim();
      await runSdkCall(
        'track',
        (sdk) => {
          sdk.lastPath = '/testbed';
          return sdk.track(name, {
            ...props,
            ...(profileId ? { profileId } : {}),
          });
        },
        { name, __path: '/testbed', ...(profileId ? { profileId } : {}), properties: props }
      );
    });

    document.getElementById('btn-funnel-step1').addEventListener('click', async () => {
      const step1 = document.getElementById('funnel-step1').value.trim() || 'view_product';
      const profileId = document.getElementById('profile-id').value.trim();
      await runSdkCall(
        'track',
        (sdk) => {
          sdk.lastPath = '/product/pro';
          return sdk.track(step1, {
            funnelStep: 1,
            ...(profileId ? { profileId } : {}),
          });
        },
        { name: step1, __path: '/product/pro', funnelStep: 1, ...(profileId ? { profileId } : {}) }
      );
    });

    document.getElementById('btn-funnel-step2').addEventListener('click', async () => {
      const step2 = document.getElementById('funnel-step2').value.trim() || 'checkout_completed';
      const profileId = document.getElementById('profile-id').value.trim();
      await runSdkCall(
        'track',
        (sdk) => {
          sdk.lastPath = '/checkout/success';
          return sdk.track(step2, {
            funnelStep: 2,
            ...(profileId ? { profileId } : {}),
          });
        },
        { name: step2, __path: '/checkout/success', funnelStep: 2, ...(profileId ? { profileId } : {}) }
      );
    });

    document.getElementById('btn-funnel-both').addEventListener('click', async () => {
      const step1 = document.getElementById('funnel-step1').value.trim() || 'view_product';
      const step2 = document.getElementById('funnel-step2').value.trim() || 'checkout_completed';
      const profileId = document.getElementById('profile-id').value.trim();
      const firstOk = await runSdkCall(
        'track',
        (sdk) => {
          sdk.lastPath = '/product/pro';
          return sdk.track(step1, {
            funnelStep: 1,
            ...(profileId ? { profileId } : {}),
          });
        },
        { name: step1, __path: '/product/pro', funnelStep: 1, ...(profileId ? { profileId } : {}) }
      );
      if (!firstOk) return;
      await new Promise((r) => setTimeout(r, 350));
      await runSdkCall(
        'track',
        (sdk) => {
          sdk.lastPath = '/checkout/success';
          return sdk.track(step2, {
            funnelStep: 2,
            ...(profileId ? { profileId } : {}),
          });
        },
        { name: step2, __path: '/checkout/success', funnelStep: 2, ...(profileId ? { profileId } : {}) }
      );
    });

    document.getElementById('btn-identify').addEventListener('click', async () => {
      const profileId = document.getElementById('profile-id').value.trim();
      if (!profileId) {
        setStatus('请填写用户 ID (profileId)', 'err');
        return;
      }
      let properties = {};
      try {
        properties = JSON.parse(document.getElementById('profile-props').value || '{}');
      } catch {
        setStatus('画像属性 JSON 格式无效', 'err');
        return;
      }
      const payload = {
        profileId,
        firstName: document.getElementById('profile-first').value.trim(),
        lastName: document.getElementById('profile-last').value.trim(),
        email: document.getElementById('profile-email').value.trim(),
        properties,
      };
      await runSdkCall('identify', (sdk) => sdk.identify(payload), payload);
    });

    document.getElementById('btn-increment').addEventListener('click', async () => {
      const profileId = document.getElementById('profile-id').value.trim();
      if (!profileId) {
        setStatus('请填写用户 ID (profileId)', 'err');
        return;
      }
      const payload = { profileId, property: 'logins', value: 1 };
      await runSdkCall('increment', (sdk) => sdk.increment(payload), payload);
    });

    document.getElementById('btn-clear-log').addEventListener('click', () => {
      eventLog.textContent = '日志已清空。';
    });

    loadProjects();
  </script>
  <script type="module" src="/_acde/overlay.js"></script>
</body>
</html>`;
}
