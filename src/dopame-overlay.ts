export function renderOverlayJs(): string {
  return `// Dopame OS integration layer: registers acde:actions handlers, provides in-app link opener,
// SDK testbed shortcut, bundled service health panel, and analytics snapshot export.
(async () => {
  if (window.__OPENPANEL_DOPAME_OVERLAY__) return;
  window.__OPENPANEL_DOPAME_OVERLAY__ = true;

  // 1. Register Dopame OS 总管 AI actions (acde:actions)
  const ACTION_NAMES = [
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
      for (const actionName of ACTION_NAMES) {
        actionsApi.handle(actionName, async (args, call) => {
          try {
            const res = await fetch('/_acde/api/actions/' + encodeURIComponent(actionName), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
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
        });
      }
    }
  } catch {
    // Running outside Dopame OS (or acde:actions not yet enabled in this runtime)
  }

  // 2. Intercept same-origin window.open calls (e.g. share links) so they open cleanly in-app
  const origOpen = window.open.bind(window);
  window.open = function (url, target, features) {
    try {
      if (typeof url === 'string' && url) {
        const parsed = new URL(url, window.location.origin);
        if (parsed.origin === window.location.origin) {
          window.location.assign(parsed.pathname + parsed.search + parsed.hash);
          return window;
        }
      }
    } catch {
      // fall through
    }
    return origOpen(url, target, features);
  };

  // 3. Inject accessible Dopame OS floating toolbar & dialogs
  function mountToolbar() {
    if (!document.body || document.getElementById('dopame-openpanel-bar')) return;

    const style = document.createElement('style');
    style.textContent = \`
      #dopame-openpanel-bar {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 99990;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 10px;
        border-radius: 999px;
        background: rgba(15, 23, 42, 0.94);
        border: 1px solid rgba(56, 189, 248, 0.35);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
        font: 12px/1.2 system-ui, -apple-system, sans-serif;
        color: #e6edf7;
      }
      #dopame-openpanel-bar button, #dopame-openpanel-bar a {
        border: 1px solid rgba(148, 163, 184, 0.25);
        background: rgba(30, 41, 59, 0.9);
        color: #e6edf7;
        border-radius: 999px;
        padding: 5px 10px;
        cursor: pointer;
        text-decoration: none;
        font-size: 12px;
        font-weight: 600;
      }
      #dopame-openpanel-bar button:hover, #dopame-openpanel-bar a:hover {
        border-color: #38bdf8;
        color: #38bdf8;
      }
      .dopame-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 99995;
        background: rgba(0, 0, 0, 0.55);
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

    const bar = document.createElement('div');
    bar.id = 'dopame-openpanel-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Dopame 工具栏');

    const onTestbed = window.location.pathname.startsWith('/testbed');
    const navLink = document.createElement('a');
    navLink.href = onTestbed ? '/' : '/testbed';
    navLink.textContent = onTestbed ? '返回控制台' : 'SDK 测试页';
    navLink.setAttribute('aria-label', onTestbed ? '返回 OpenPanel 控制台' : '打开内嵌 SDK 测试页');

    const openLinkBtn = document.createElement('button');
    openLinkBtn.type = 'button';
    openLinkBtn.textContent = '打开链接';
    openLinkBtn.setAttribute('aria-label', '打开应用内链接或分享链接');
    openLinkBtn.addEventListener('click', showOpenLinkDialog);

    const statusBtn = document.createElement('button');
    statusBtn.type = 'button';
    statusBtn.textContent = '服务状态';
    statusBtn.setAttribute('aria-label', '查看随包服务状态与导出数据');
    statusBtn.addEventListener('click', showStatusDialog);

    bar.append(navLink, openLinkBtn, statusBtn);
    document.body.appendChild(bar);
  }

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
        window.location.assign(u.pathname + u.search + u.hash);
      } catch {
        window.location.assign(raw.startsWith('/') ? raw : '/' + raw);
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
          if (acdeFs && typeof acdeFs.writeText === 'function') {
            await acdeFs.writeText('private', filename, text);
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountToolbar, { once: true });
  } else {
    mountToolbar();
  }
})();
`;
}
