export function renderStudioHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OpenPanel Dopame 扩展工具箱</title>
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
      gap: 14px;
      padding: 14px 24px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
      position: sticky;
      top: 0;
      z-index: 10;
    }
    header h1 { margin: 0; font-size: 18px; display: flex; align-items: center; gap: 10px; }
    .pill { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: rgba(56,189,248,0.16); color: var(--accent); border: 1px solid rgba(56,189,248,0.35); }
    nav { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .container { max-width: 1180px; margin: 0 auto; padding: 20px 24px 80px; }
    .project-bar {
      display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
      background: var(--panel); border: 1px solid var(--border); border-radius: 12px;
      padding: 12px 16px; margin-bottom: 16px;
    }
    .project-bar select { max-width: 340px; margin: 0; }
    .tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
    .tab-btn {
      padding: 9px 15px; border-radius: 10px; border: 1px solid var(--border);
      background: var(--panel); color: var(--muted); font-weight: 600; font-size: 13px; cursor: pointer;
    }
    .tab-btn[aria-selected="true"] {
      background: rgba(56,189,248,0.16); border-color: var(--accent); color: var(--text);
    }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 18px; margin-bottom: 16px;
    }
    .card h2 { margin: 0 0 6px; font-size: 16px; }
    .muted { color: var(--muted); font-size: 13px; margin: 0 0 12px; }
    label { display: block; font-size: 13px; color: var(--muted); margin-bottom: 4px; }
    input, select, textarea {
      width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--panel-2); color: var(--text); font-size: 13px; margin-bottom: 10px;
    }
    textarea { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    button, a.btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      padding: 8px 13px; border-radius: 8px; border: 1px solid var(--border);
      background: var(--panel-2); color: var(--text); font-size: 13px; font-weight: 600;
      cursor: pointer; text-decoration: none;
    }
    button:hover, a.btn:hover { border-color: var(--accent); }
    button.primary { background: #0284c7; border-color: #38bdf8; color: #fff; }
    button.success { background: #059669; border-color: #34d399; color: #fff; }
    button.danger { background: #991b1b; border-color: #f87171; color: #fff; }
    .status {
      padding: 10px 12px; border-radius: 8px; font-size: 13px;
      border: 1px solid var(--border); background: var(--panel-2); margin-top: 10px;
    }
    .status.ok { border-color: rgba(52,211,153,0.45); color: var(--green); }
    .status.err { border-color: rgba(248,113,113,0.45); color: var(--danger); }
    .table-wrap { overflow: auto; max-height: 400px; border: 1px solid var(--border); border-radius: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 8px 10px; text-align: left; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { background: var(--panel-2); color: var(--muted); position: sticky; top: 0; }
    code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    pre.json {
      background: #070a10; border: 1px solid var(--border); border-radius: 8px;
      padding: 10px; max-height: 260px; overflow: auto; font-size: 12px; margin: 10px 0 0;
    }
    .badge-ok { color: var(--green); font-weight: 700; }
    .badge-err { color: var(--danger); font-weight: 700; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <header>
    <h1>
      <span>OpenPanel Dopame 扩展工具箱</span>
      <span class="pill">4 项增强功能</span>
    </h1>
    <nav aria-label="主导航">
      <a class="btn" href="/" aria-label="返回 OpenPanel 控制台">← 返回控制台</a>
      <a class="btn" href="/testbed" aria-label="前往 SDK 测试页">SDK 测试页</a>
    </nav>
  </header>

  <main class="container">
    <section class="project-bar" aria-label="当前工作项目选择">
      <label for="studio-project" style="margin:0;white-space:nowrap;color:var(--text);font-weight:600;">当前项目：</label>
      <select id="studio-project" aria-label="选择分析项目">
        <option value="">正在加载项目...</option>
      </select>
      <button type="button" id="btn-reload-projects" aria-label="刷新项目列表">刷新项目</button>
      <span id="project-meta" class="muted" style="margin:0;"></span>
    </section>

    <div class="tabs" role="tablist" aria-label="扩展功能切换">
      <button type="button" class="tab-btn" role="tab" id="tab-inspector" aria-selected="true" aria-controls="panel-inspector">1. 实时埋点抓包与重放</button>
      <button type="button" class="tab-btn" role="tab" id="tab-seeder" aria-selected="false" aria-controls="panel-seeder">2. 可视化场景数据模拟器</button>
      <button type="button" class="tab-btn" role="tab" id="tab-sql" aria-selected="false" aria-controls="panel-sql">3. ClickHouse SQL 探索器</button>
      <button type="button" class="tab-btn" role="tab" id="tab-export" aria-selected="false" aria-controls="panel-export">4. 多格式离线报告导出</button>
    </div>

    <!-- Panel 1: Event Inspector & Replay -->
    <section id="panel-inspector" class="card" role="tabpanel" aria-labelledby="tab-inspector">
      <h2>实时埋点抓包与重放调试器（Live Event Inspector &amp; Replay）</h2>
      <p class="muted">网关实时截获发往 <code>/_api/track</code> 与 <code>/track</code> 的最近 200 条原始埋点请求，展示 HTTP 状态、耗时、完整请求/响应载荷与拒绝原因，并支持一键重放（Replay）。</p>
      <div class="row" style="margin-bottom:8px;">
        <div>
          <label for="inspector-search">搜索事件名 / Profile ID / Client ID</label>
          <input id="inspector-search" type="text" placeholder="例如 checkout_completed 或 user_alice" aria-label="搜索抓包事件" />
        </div>
        <div>
          <label for="inspector-status">按状态筛选</label>
          <select id="inspector-status" aria-label="筛选抓包状态">
            <option value="">全部状态</option>
            <option value="ok">仅成功 (2xx)</option>
            <option value="error">仅失败 (4xx/5xx)</option>
          </select>
        </div>
      </div>
      <div class="actions" style="margin-bottom:12px;">
        <button type="button" class="primary" id="btn-refresh-inspector" aria-label="刷新抓包列表">刷新抓包记录</button>
        <button type="button" class="danger" id="btn-clear-inspector" aria-label="清空抓包记录">清空记录</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>时间</th>
              <th>状态</th>
              <th>耗时</th>
              <th>类型 / 事件名</th>
              <th>Profile ID</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody id="inspector-tbody">
            <tr><td colspan="6" class="muted">暂无抓包记录，前往 SDK 测试页或使用数据模拟器上报即可实时看到。</td></tr>
          </tbody>
        </table>
      </div>
      <pre id="inspector-detail" class="json" aria-label="抓包请求详情">点击表格中任意行的「查看详情」显示完整请求体与响应体。</pre>
    </section>

    <!-- Panel 2: Demo Journey Seeder -->
    <section id="panel-seeder" class="card" role="tabpanel" aria-labelledby="tab-seeder" hidden>
      <h2>可视化场景数据模拟器（Demo Journey Seeder）</h2>
      <p class="muted">一键通过真实 <code>/track</code> → Redis → Worker → ClickHouse 管线向当前项目生成带属性的访客画像、页面访问和多步漏斗转化旅程，装完即看真实图表、漏斗与用户画像。</p>
      <div class="row">
        <div>
          <label for="seeder-preset">业务场景预设</label>
          <select id="seeder-preset" aria-label="选择模拟场景">
            <option value="ecommerce">电商购物漏斗 (view_product → add_to_cart → checkout_completed)</option>
            <option value="saas">SaaS 注册转化漏斗 (landing_viewed → signup_started → workspace_created → subscription_activated)</option>
            <option value="custom">自定义多步漏斗</option>
          </select>
        </div>
        <div>
          <label for="seeder-users">模拟用户数 (1 - 50)</label>
          <input id="seeder-users" type="number" min="1" max="50" value="10" aria-label="模拟用户数量" />
        </div>
        <div>
          <label for="seeder-rate">单步转化率 (10% - 100%)</label>
          <input id="seeder-rate" type="number" min="10" max="100" value="70" aria-label="单步漏斗转化率百分比" />
        </div>
      </div>
      <div id="seeder-custom-wrap" hidden>
        <label for="seeder-custom-steps">自定义漏斗步骤（英文逗号分隔，至少 2 步）</label>
        <input id="seeder-custom-steps" type="text" value="page_opened,form_submitted,payment_done" aria-label="自定义漏斗步骤" />
      </div>
      <div class="actions">
        <button type="button" class="success" id="btn-run-seeder" aria-label="开始生成模拟数据">一键生成模拟旅程数据</button>
      </div>
      <div id="seeder-status" class="status" role="status">就绪。</div>
      <pre id="seeder-result" class="json" aria-label="数据模拟结果"></pre>
    </section>

    <!-- Panel 3: ClickHouse Read-Only SQL Playground -->
    <section id="panel-sql" class="card" role="tabpanel" aria-labelledby="tab-sql" hidden>
      <h2>ClickHouse 只读 SQL 探索器（SQL Playground）</h2>
      <p class="muted">直接对随包 ClickHouse <code>openpanel</code> 数据库执行安全只读查询（<code>readonly=1</code>，限 500 行），内置常用分析模板并支持将结果一键导出为 CSV。</p>
      <div class="actions" id="sql-template-bar" style="margin-bottom:10px;"></div>
      <label for="sql-input">SQL 查询语句（仅限 SELECT / WITH / SHOW / DESCRIBE）</label>
      <textarea id="sql-input" rows="6" aria-label="SQL 查询输入框">SELECT name, count() AS total_events, uniq(profile_id) AS unique_users FROM events GROUP BY name ORDER BY total_events DESC LIMIT 50</textarea>
      <div class="actions">
        <button type="button" class="primary" id="btn-run-sql" aria-label="执行 SQL 查询">执行查询 (SELECT)</button>
        <button type="button" id="btn-sql-export-csv" aria-label="导出查询结果为 CSV">导出结果为 CSV</button>
      </div>
      <div id="sql-status" class="status" role="status">输入或选择一个模板后点击「执行查询」。</div>
      <div class="table-wrap" style="margin-top:12px;">
        <table id="sql-result-table">
          <thead></thead>
          <tbody></tbody>
        </table>
      </div>
    </section>

    <!-- Panel 4: Multi-Format Offline Exporter -->
    <section id="panel-export" class="card" role="tabpanel" aria-labelledby="tab-export" hidden>
      <h2>多格式离线分析报告导出（CSV / JSON + acde:fs）</h2>
      <p class="muted">将当前项目的事件明细（CSV）、用户画像列表（CSV）或完整分析报告（JSON）导出到本地文件。在 Dopame OS 下优先通过 <code>acde:fs</code> 写入应用私有目录 <code>private/</code>，普通浏览器自动触发下载。</p>
      <div class="actions">
        <button type="button" class="primary" id="btn-export-events-csv" aria-label="导出事件明细 CSV">导出事件明细 (events.csv)</button>
        <button type="button" class="primary" id="btn-export-profiles-csv" aria-label="导出用户画像 CSV">导出用户画像 (profiles.csv)</button>
        <button type="button" class="success" id="btn-export-snapshot-json" aria-label="导出完整分析报告 JSON">导出完整分析报告 (report.json)</button>
      </div>
      <div id="export-status" class="status" role="status">选择一个格式即可导出当前项目数据。</div>
      <pre id="export-preview" class="json" aria-label="导出内容预览"></pre>
    </section>
  </main>

  <script type="module">
    const projectSelect = document.getElementById('studio-project');
    const projectMeta = document.getElementById('project-meta');
    let projects = [];
    let lastSqlCsv = '';

    function escapeHtml(text) {
      return String(text ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
    }

    function currentProject() {
      return projects.find((p) => p.id === projectSelect.value) || projects[0] || null;
    }

    // Tab switching
    const tabBtns = [...document.querySelectorAll('[role="tab"]')];
    const panels = [...document.querySelectorAll('[role="tabpanel"]')];
    function selectTab(tabId) {
      for (const b of tabBtns) {
        const active = b.id === tabId;
        b.setAttribute('aria-selected', String(active));
      }
      for (const p of panels) {
        p.hidden = p.getAttribute('aria-labelledby') !== tabId;
      }
    }
    for (const b of tabBtns) {
      b.addEventListener('click', () => selectTab(b.id));
    }
    if (location.hash === '#seeder') selectTab('tab-seeder');
    else if (location.hash === '#sql') selectTab('tab-sql');
    else if (location.hash === '#export') selectTab('tab-export');

    async function saveTextFile(filename, content, mime) {
      try {
        const fsMod = await import('acde:fs');
        const acdeFs = fsMod?.fs ?? fsMod?.default;
        if (acdeFs && typeof acdeFs.writeFile === 'function') {
          await acdeFs.writeFile('private', filename, content);
          return '已通过 acde:fs 保存至 private/' + filename;
        }
      } catch {}
      const blob = new Blob([content], { type: mime });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
      return '已触发下载：' + filename;
    }

    async function loadProjects() {
      try {
        const res = await fetch('/_acde/api/projects');
        if (!res.ok) {
          projectSelect.innerHTML = '<option value="">未登录（请先在控制台登录并建项目）</option>';
          projectMeta.textContent = '';
          return;
        }
        const data = await res.json();
        projects = data.projects || [];
        if (projects.length === 0) {
          projectSelect.innerHTML = '<option value="">暂无项目</option>';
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
        onProjectChange();
      } catch (err) {
        projectMeta.textContent = '加载失败: ' + err.message;
      }
    }

    async function onProjectChange() {
      const p = currentProject();
      projectMeta.textContent = p ? ('projectId: ' + p.id + ' · clientId: ' + (p.clientId || '无')) : '';
      await loadSqlTemplates();
    }

    projectSelect.addEventListener('change', onProjectChange);
    document.getElementById('btn-reload-projects').addEventListener('click', loadProjects);

    // 1. Inspector
    let cachedCaptures = [];
    async function loadCaptures() {
      const q = document.getElementById('inspector-search').value.trim();
      const st = document.getElementById('inspector-status').value;
      const params = new URLSearchParams();
      if (q) params.set('search', q);
      if (st) params.set('status', st);
      const res = await fetch('/_acde/api/inspector?' + params.toString());
      const data = await res.json();
      cachedCaptures = data.captures || [];
      const tbody = document.getElementById('inspector-tbody');
      if (cachedCaptures.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="muted">暂无匹配的抓包记录。</td></tr>';
        return;
      }
      tbody.innerHTML = cachedCaptures.map((c) => {
        const ok = c.status >= 200 && c.status < 300;
        const safeId = escapeHtml(c.id);
        return '<tr>' +
          '<td>' + escapeHtml(new Date(c.timestamp).toLocaleTimeString()) + '</td>' +
          '<td class="' + (ok ? 'badge-ok' : 'badge-err') + '">' + escapeHtml(c.status) + '</td>' +
          '<td>' + escapeHtml(c.durationMs) + ' ms</td>' +
          '<td><code>' + escapeHtml(c.eventType) + '</code> · <strong>' + escapeHtml(c.eventName || '-') + '</strong></td>' +
          '<td>' + escapeHtml(c.profileId || '-') + '</td>' +
          '<td><button type="button" data-detail="' + safeId + '">查看详情</button> <button type="button" data-replay="' + safeId + '">重放</button></td>' +
          '</tr>';
      }).join('');
    }
    document.getElementById('inspector-tbody').addEventListener('click', async (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const detailId = btn.getAttribute('data-detail');
      const replayId = btn.getAttribute('data-replay');
      if (detailId) {
        const item = cachedCaptures.find((x) => x.id === detailId);
        document.getElementById('inspector-detail').textContent = JSON.stringify(item, null, 2);
      }
      if (replayId) {
        btn.disabled = true;
        btn.textContent = '重放中...';
        try {
          const res = await fetch('/_acde/api/inspector/' + encodeURIComponent(replayId) + '/replay', { method: 'POST' });
          const out = await res.json();
          document.getElementById('inspector-detail').textContent = '重放完成:\\n' + JSON.stringify(out, null, 2);
          await loadCaptures();
        } finally {
          btn.disabled = false;
        }
      }
    });
    document.getElementById('btn-refresh-inspector').addEventListener('click', loadCaptures);
    document.getElementById('inspector-search').addEventListener('input', loadCaptures);
    document.getElementById('inspector-status').addEventListener('change', loadCaptures);
    document.getElementById('btn-clear-inspector').addEventListener('click', async () => {
      await fetch('/_acde/api/inspector', { method: 'DELETE' });
      document.getElementById('inspector-detail').textContent = '已清空抓包记录。';
      await loadCaptures();
    });

    // 2. Seeder
    const seederPreset = document.getElementById('seeder-preset');
    seederPreset.addEventListener('change', () => {
      document.getElementById('seeder-custom-wrap').hidden = seederPreset.value !== 'custom';
    });
    document.getElementById('btn-run-seeder').addEventListener('click', async () => {
      const p = currentProject();
      const statusEl = document.getElementById('seeder-status');
      const resultEl = document.getElementById('seeder-result');
      if (!p || !p.clientId) {
        statusEl.className = 'status err';
        statusEl.textContent = '请先登录并选择一个带有 clientId 的项目。';
        return;
      }
      statusEl.className = 'status';
      statusEl.textContent = '正在向 OpenPanel 真实采集管线写入模拟数据...';
      const payload = {
        clientId: p.clientId,
        preset: seederPreset.value,
        userCount: Number(document.getElementById('seeder-users').value || 10),
        conversionRate: Number(document.getElementById('seeder-rate').value || 70) / 100,
        customSteps: document.getElementById('seeder-custom-steps').value.split(',').map((s) => s.trim()).filter(Boolean),
      };
      const res = await fetch('/_acde/api/seeder', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        statusEl.className = 'status err';
        statusEl.textContent = '生成失败: ' + (data.error || res.status);
        return;
      }
      statusEl.className = 'status ok';
      statusEl.textContent = '完成！已生成 ' + data.usersCreated + ' 个用户画像、共上报 ' + data.eventsSent + ' 条真实事件（约 1 秒后可在实时/漏斗/画像页查看）。';
      resultEl.textContent = JSON.stringify(data, null, 2);
      loadCaptures();
    });

    // 3. SQL Playground
    async function loadSqlTemplates() {
      const p = currentProject();
      const url = '/_acde/api/sql/templates' + (p ? '?projectId=' + encodeURIComponent(p.id) : '');
      const res = await fetch(url);
      const data = await res.json();
      const bar = document.getElementById('sql-template-bar');
      bar.innerHTML = '';
      for (const tpl of data.templates || []) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = tpl.label;
        b.addEventListener('click', () => {
          document.getElementById('sql-input').value = tpl.sql;
        });
        bar.appendChild(b);
      }
    }
    document.getElementById('btn-run-sql').addEventListener('click', async () => {
      const sql = document.getElementById('sql-input').value;
      const statusEl = document.getElementById('sql-status');
      statusEl.className = 'status';
      statusEl.textContent = '正在执行 ClickHouse 只读查询...';
      const res = await fetch('/_acde/api/sql/query', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sql }),
      });
      const data = await res.json();
      if (!res.ok) {
        statusEl.className = 'status err';
        statusEl.textContent = data.error || ('查询失败: ' + res.status);
        return;
      }
      lastSqlCsv = data.csv || '';
      statusEl.className = 'status ok';
      statusEl.textContent = '查询成功：返回 ' + data.rowCount + ' 行，耗时 ' + data.elapsedMs + ' ms。';
      const thead = document.querySelector('#sql-result-table thead');
      const tbody = document.querySelector('#sql-result-table tbody');
      thead.innerHTML = '<tr>' + (data.columns || []).map((c) => '<th>' + escapeHtml(c) + '</th>').join('') + '</tr>';
      tbody.innerHTML = (data.rows || []).map((r) => '<tr>' + (data.columns || []).map((c) => {
        const v = r[c];
        const s = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '');
        return '<td>' + escapeHtml(s) + '</td>';
      }).join('') + '</tr>').join('');
    });
    document.getElementById('btn-sql-export-csv').addEventListener('click', async () => {
      const statusEl = document.getElementById('sql-status');
      if (!lastSqlCsv) {
        statusEl.className = 'status err';
        statusEl.textContent = '请先执行一次查询再导出 CSV。';
        return;
      }
      const msg = await saveTextFile('openpanel-sql-' + Date.now() + '.csv', lastSqlCsv, 'text/csv;charset=utf-8');
      statusEl.className = 'status ok';
      statusEl.textContent = msg;
    });

    // 4. Multi-Format Exporter
    async function runExport(endpoint, filename, mime) {
      const p = currentProject();
      const statusEl = document.getElementById('export-status');
      const previewEl = document.getElementById('export-preview');
      if (!p) {
        statusEl.className = 'status err';
        statusEl.textContent = '请先登录并选择一个项目。';
        return;
      }
      statusEl.className = 'status';
      statusEl.textContent = '正在从 ClickHouse / API 导出 ' + filename + '...';
      const res = await fetch(endpoint + '?projectId=' + encodeURIComponent(p.id));
      const text = await res.text();
      if (!res.ok) {
        statusEl.className = 'status err';
        statusEl.textContent = '导出失败 (' + res.status + '): ' + text;
        return;
      }
      previewEl.textContent = text.slice(0, 4000) + (text.length > 4000 ? '\\n... (truncated preview)' : '');
      const msg = await saveTextFile(p.id + '-' + filename, text, mime);
      statusEl.className = 'status ok';
      statusEl.textContent = msg + '（共 ' + text.length + ' 字节）';
    }
    document.getElementById('btn-export-events-csv').addEventListener('click', () =>
      runExport('/_acde/api/export/events.csv', 'events.csv', 'text/csv;charset=utf-8')
    );
    document.getElementById('btn-export-profiles-csv').addEventListener('click', () =>
      runExport('/_acde/api/export/profiles.csv', 'profiles.csv', 'text/csv;charset=utf-8')
    );
    document.getElementById('btn-export-snapshot-json').addEventListener('click', () =>
      runExport('/_acde/api/export', 'report.json', 'application/json;charset=utf-8')
    );

    await loadProjects();
    await loadCaptures();
  </script>
  <script type="module" src="/_acde/overlay.js"></script>
</body>
</html>`;
}
