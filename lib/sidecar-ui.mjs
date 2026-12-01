import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function findPreloadJs(env = process.env, home = homedir()) {
  const candidates = [
    env.ANTIGRAVITY_APP_DATA_DIR && join(env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    join(home, '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) {
      try { return readFileSync(p, 'utf8'); } catch {}
    }
  }
  return '';
}

function readJsonBody(req, maxBytes = 8192) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

export function renderSidecarHtml({ version = '3.0.0' } = {}) {
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Persian RTL & Vazirmatn</title>
  <script src="/preload.js"></script>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600;700&display=swap');
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body {
      margin: 0;
      padding: 14px;
      direction: rtl;
      background: var(--background, #131313);
      color: var(--foreground, #f4f4f5);
      font-family: 'Vazirmatn', 'Vazir', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-size: 12.5px;
      line-height: 1.65;
    }
    .card {
      border: 1px solid var(--border, rgba(160, 160, 170, 0.2));
      background: var(--card, rgba(160, 160, 170, 0.06));
      border-radius: 10px;
      padding: 13px;
      margin-bottom: 11px;
    }
    .row-between {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      font-weight: 600;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: #f59e0b;
      flex-shrink: 0;
    }
    .dot[data-ok="1"] { background: #10b981; box-shadow: 0 0 8px rgba(16,185,129,0.55); }
    .muted { font-size: 11.5px; opacity: 0.72; margin-top: 4px; }
    .btn {
      appearance: none;
      border: 1px solid var(--border, rgba(160,160,170,0.28));
      background: rgba(160,160,170,0.12);
      color: inherit;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 600;
      padding: 6px 11px;
      border-radius: 6px;
      cursor: pointer;
    }
    .btn:hover { background: rgba(160,160,170,0.22); }
    .btn-primary {
      background: #10b981;
      border-color: #10b981;
      color: #ffffff;
    }
    .btn-primary:hover { background: #059669; }
    .cmd {
      margin-top: 8px;
      padding: 7px 9px;
      border-radius: 6px;
      background: rgba(0,0,0,0.22);
      border: 1px solid var(--border, rgba(160,160,170,0.18));
      font-family: Consolas, monospace;
      font-size: 11px;
      direction: ltr;
      text-align: left;
      word-break: break-all;
    }
    .section-label { font-size: 11.5px; font-weight: 600; margin-bottom: 6px; opacity: 0.86; }
    .seg { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; margin-bottom: 10px; }
    .seg button {
      border: 1px solid var(--border, rgba(160,160,170,0.2));
      background: transparent;
      color: inherit;
      font-family: inherit;
      font-size: 11.5px;
      padding: 5px;
      border-radius: 6px;
      cursor: pointer;
    }
    .seg button[data-selected="1"] {
      background: rgba(16,185,129,0.18);
      border-color: #10b981;
      font-weight: 600;
    }
    select, input[type="text"] {
      width: 100%;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid var(--border, rgba(160,160,170,0.25));
      background: #18181b;
      color: #f4f4f5;
      color-scheme: dark;
      font-family: inherit;
      font-size: 12px;
      margin-bottom: 9px;
    }
    select option {
      background: #18181b;
      color: #f4f4f5;
    }
    html[data-theme="light"] select,
    html[data-theme="light"] input[type="text"] {
      background: #ffffff;
      color: #18181b;
      color-scheme: light;
    }
    html[data-theme="light"] select option {
      background: #ffffff;
      color: #18181b;
    }
    .toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 0;
      cursor: pointer;
    }
    input[type="checkbox"] { accent-color: #10b981; width: 15px; height: 15px; cursor: pointer; }
    .actions { display: flex; gap: 6px; margin-top: 8px; }
    .actions .btn { flex: 1; }
    .feedback {
      margin-top: 9px;
      padding: 8px 10px;
      border-radius: 7px;
      font-size: 11.5px;
      line-height: 1.55;
      border: 1px solid rgba(160, 160, 170, 0.28);
      background: rgba(160, 160, 170, 0.08);
    }
    .feedback[data-kind="info"] { border-color: rgba(245, 158, 11, 0.45); background: rgba(245, 158, 11, 0.10); }
    .feedback[data-kind="ok"] { border-color: rgba(16, 185, 129, 0.45); background: rgba(16, 185, 129, 0.12); }
    .feedback[data-kind="err"] { border-color: rgba(244, 63, 94, 0.5); background: rgba(244, 63, 94, 0.12); }
  </style>
</head>
<body>
  <div class="card">
    <div class="row-between">
      <div class="status-pill">
        <span id="dot" class="dot"></span>
        <span id="statusTitle">در حال بررسی وضعیت...</span>
      </div>
      <span style="font-size:11px;opacity:0.6;">v${version}</span>
    </div>
    <div id="statusDesc" class="muted">پلاگین بومی Antigravity — مقاوم در برابر آپدیت</div>
    <div id="legacyBox" hidden style="margin-top:10px;padding:9px 10px;border-radius:8px;border:1px solid rgba(245,158,11,0.45);background:rgba(245,158,11,0.10);">
      <div style="font-size:11.5px;margin-bottom:7px;">پچ قدیمی app.asar هنوز روی سیستم است و می‌تواند با پنل تداخل ایجاد کند.</div>
      <button id="cleanupLegacyBtn" class="btn btn-primary" type="button" style="width:100%;">پاکسازی پچ قدیمی و ری‌استارت</button>
    </div>
    <div id="relaunchBox" hidden style="margin-top:10px;">
      <div class="actions">
        <button id="relaunchBtn" class="btn btn-primary" type="button">راه‌اندازی مجدد برای فعال‌سازی</button>
        <button id="copyCmdBtn" class="btn" type="button">کپی دستور</button>
      </div>
      <div id="manualCmd" class="cmd"></div>
    </div>
    <div id="relaunchFeedback" class="feedback" hidden></div>
  </div>

  <div class="card">
    <label class="toggle-row">
      <span>فعال بودن فارسی‌ساز و وزیرمتن (Alt+Shift+R)</span>
      <input id="enabledChk" type="checkbox" />
    </label>

    <div class="section-label" style="margin-top:8px;">حالت تشخیص جهت متن</div>
    <div class="seg" id="modeSeg">
      <button type="button" data-mode="smart">هوشمند</button>
      <button type="button" data-mode="auto">خودکار</button>
      <button type="button" data-mode="force">همیشه راست</button>
    </div>

    <div class="section-label">فونت نمایش فارسی</div>
    <select id="fontSelect">
      <option value="Vazirmatn">Vazirmatn (وزیرمتن - پیشنهادی)</option>
      <option value="Vazir">Vazir (وزیر کلاسیک)</option>
      <option value="Tahoma">Tahoma</option>
      <option value="Segoe UI">Segoe UI</option>
      <option value="custom">فونت دلخواه نصب‌شده روی سیستم...</option>
    </select>
    <input id="customFontInput" type="text" placeholder="نام فونت (مثلاً IRANSansX)" hidden dir="ltr" />

    <div class="row-between" style="margin-bottom:8px;">
      <span>اندازه نوشتار فارسی</span>
      <div style="display:flex;align-items:center;gap:6px;">
        <button id="scaleDown" class="btn" type="button">−</button>
        <span id="scaleVal" style="min-width:38px;text-align:center;direction:ltr;">100%</span>
        <button id="scaleUp" class="btn" type="button">+</button>
      </div>
    </div>

    <div class="section-label">فاصله خطوط</div>
    <div class="seg" id="lhSeg">
      <button type="button" data-lh="1.6">فشرده</button>
      <button type="button" data-lh="1.85">استاندارد</button>
      <button type="button" data-lh="2.1">باز</button>
    </div>

    <label class="toggle-row">
      <span>نمایش اعداد فارسی (بدون تغییر کپی)</span>
      <input id="digitsChk" type="checkbox" />
    </label>
    <label class="toggle-row">
      <span>راست‌چین هوشمند کادر تایپ چت</span>
      <input id="inputChk" type="checkbox" />
    </label>
    <label class="toggle-row">
      <span>ایزوله کردن کدهای درون‌خطی (LTR)</span>
      <input id="codeChk" type="checkbox" />
    </label>

    <div class="actions">
      <button id="rescanBtn" class="btn" type="button">بازآرایی صفحه</button>
      <button id="resetBtn" class="btn" type="button">بازنشانی پیش‌فرض</button>
    </div>
  </div>

  <script>
    (() => {
      const token = new URLSearchParams(location.search).get('token') || '';
      const headers = token ? { 'x-sidecar-token': token, 'content-type': 'application/json' } : { 'content-type': 'application/json' };
      const api = async (path, method = 'GET', body) => {
        const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
        return res.json();
      };

      let curSettings = {};
      let lastHealth = {};
      let lastLegacy = false;
      let lastCmd = '';
      let activeNonce = '';
      let relaunchStartedAt = 0;
      let activeBtn = null;
      let activeIdleLabel = '';
      let fastPollTimer = null;
      let forceShowManual = false;

      const stopFastPoll = () => {
        if (fastPollTimer) {
          clearInterval(fastPollTimer);
          fastPollTimer = null;
        }
      };

      const finishRelaunchUi = () => {
        stopFastPoll();
        if (activeBtn) {
          activeBtn.disabled = false;
          if (activeIdleLabel) activeBtn.textContent = activeIdleLabel;
        }
        activeNonce = '';
        relaunchStartedAt = 0;
        activeBtn = null;
        activeIdleLabel = '';
      };

      const showFeedback = (kind, text, showManual = false) => {
        const fb = document.getElementById('relaunchFeedback');
        fb.setAttribute('data-kind', kind);
        fb.textContent = text;
        fb.hidden = false;
        if (showManual) {
          forceShowManual = true;
          const relaunchBox = document.getElementById('relaunchBox');
          relaunchBox.hidden = false;
          document.getElementById('manualCmd').textContent = lastCmd;
        }
      };

      const STAGE_LABELS = {
        'scheduled': '۱/۴ درخواست ثبت شد؛ در انتظار شروع اسکریپت مستقل...',
        'worker-started': '۱/۴ اسکریپت مستقل فعال شد؛ آماده بستن Antigravity...',
        'closing-app': '۲/۴ در حال بستن پنجره‌های Antigravity...',
        'restoring-asar': '۳/۴ در حال پاکسازی پچ قدیمی app.asar...',
        'launching-app': '۴/۴ در حال اجرای مجدد Antigravity با پلاگین بومی...'
      };

      const applyState = (data) => {
        if (data.health) lastHealth = data.health;
        if (typeof data.legacyAsarPatched === 'boolean') lastLegacy = data.legacyAsarPatched;
        const h = lastHealth;
        curSettings = data.settings || curSettings;
        if (data.manualCommand) lastCmd = data.manualCommand;

        const dot = document.getElementById('dot');
        const title = document.getElementById('statusTitle');
        const desc = document.getElementById('statusDesc');
        const legacyBox = document.getElementById('legacyBox');
        const relaunchBox = document.getElementById('relaunchBox');

        legacyBox.hidden = lastLegacy !== true;

        if (h.connected) {
          dot.setAttribute('data-ok', '1');
          title.textContent = 'متصل و فعال (' + h.targetCount + ' پنجره)';
          desc.textContent = 'بدون نیاز به دستکاری app.asar — در آپدیت‌های بعدی هم فعال می‌ماند.';
          relaunchBox.hidden = !forceShowManual;
          if (forceShowManual) document.getElementById('manualCmd').textContent = lastCmd;
        } else {
          dot.setAttribute('data-ok', '0');
          title.textContent = 'نیاز به یک‌بار راه‌اندازی با پورت دیباگ';
          desc.textContent = 'بعد از این کار، شورتکات‌ها خودکار اصلاح می‌شوند و در آپدیت‌های بعدی هم فعال می‌ماند.';
          relaunchBox.hidden = false;
          document.getElementById('manualCmd').textContent = lastCmd;
        }

        const rs = data.relaunchStatus;
        if (activeNonce) {
          const elapsed = Date.now() - relaunchStartedAt;
          if (rs && rs.nonce === activeNonce) {
            if (rs.stage === 'done') {
              finishRelaunchUi();
              if (rs.restoreError) {
                showFeedback('info', 'ری‌استارت انجام شد اما پاکسازی app.asar خطا داشت: ' + rs.restoreError, true);
              } else {
                showFeedback('ok', 'پاکسازی و ری‌استارت با موفقیت انجام شد.');
              }
            } else if (rs.stage === 'failed') {
              finishRelaunchUi();
              showFeedback('err', 'خطا در ری‌استارت خودکار: ' + (rs.error || rs.restoreError || 'نامشخص'), true);
            } else if (rs.stage === 'scheduled' && elapsed > 8000) {
              finishRelaunchUi();
              showFeedback('info', 'اسکریپت ری‌استارت پاسخ نداد (احتمالاً محدودیت امنیتی ویندوز). لطفاً Antigravity را ببندید و فایل Uninstall-RTL.bat (یا دستور زیر) را اجرا کنید.', true);
            } else if (elapsed > 20000) {
              finishRelaunchUi();
              showFeedback('info', 'زمان انتظار ری‌استارت به پایان رسید. لطفاً Antigravity را دستی ببندید و Uninstall-RTL.bat یا دستور زیر را اجرا کنید.', true);
            } else {
              showFeedback('info', STAGE_LABELS[rs.stage] || ('در حال اجرا: ' + rs.stage));
            }
          } else if (elapsed > 8000) {
            finishRelaunchUi();
            showFeedback('info', 'اسکریپت ری‌استارت پاسخ نداد (احتمالاً محدودیت امنیتی ویندوز). لطفاً Antigravity را ببندید و فایل Uninstall-RTL.bat (یا دستور زیر) را اجرا کنید.', true);
          }
        } else if (rs && rs.stage === 'done' && rs.restoredAsar === true && lastLegacy === false) {
          showFeedback('ok', 'پچ قدیمی app.asar با موفقیت پاکسازی شد.');
        } else if (rs && rs.restoreError && lastLegacy === true) {
          showFeedback('info', 'پاکسازی خودکار app.asar ناموفق بود: ' + rs.restoreError, true);
        }

        document.getElementById('enabledChk').checked = curSettings.enabled !== false;
        document.getElementById('digitsChk').checked = Boolean(curSettings.persianDigits);
        document.getElementById('inputChk').checked = curSettings.rtlInput !== false;
        document.getElementById('codeChk').checked = curSettings.isolateInlineCode !== false;
        document.getElementById('fontSelect').value = curSettings.font || 'Vazirmatn';
        const cf = document.getElementById('customFontInput');
        cf.hidden = curSettings.font !== 'custom';
        if (document.activeElement !== cf) cf.value = curSettings.customFont || '';
        document.getElementById('scaleVal').textContent = (curSettings.fontScale || 100) + '%';

        for (const btn of document.querySelectorAll('#modeSeg button')) {
          btn.setAttribute('data-selected', btn.dataset.mode === curSettings.mode ? '1' : '0');
        }
        for (const btn of document.querySelectorAll('#lhSeg button')) {
          btn.setAttribute('data-selected', Number(btn.dataset.lh) === Number(curSettings.lineHeight) ? '1' : '0');
        }
      };

      const save = async (patch) => {
        const res = await api('/api/settings', 'POST', patch);
        if (res && res.ok && res.settings) {
          applyState({ settings: res.settings });
        } else if (res && res.error) {
          document.getElementById('statusDesc').textContent = 'خطا در ذخیره: ' + res.error;
        }
      };

      document.getElementById('enabledChk').addEventListener('change', e => save({ enabled: e.target.checked }));
      document.getElementById('digitsChk').addEventListener('change', e => save({ persianDigits: e.target.checked }));
      document.getElementById('inputChk').addEventListener('change', e => save({ rtlInput: e.target.checked }));
      document.getElementById('codeChk').addEventListener('change', e => save({ isolateInlineCode: e.target.checked }));
      document.getElementById('fontSelect').addEventListener('change', e => save({ font: e.target.value }));
      document.getElementById('customFontInput').addEventListener('input', e => save({ customFont: e.target.value }));
      document.getElementById('scaleUp').addEventListener('click', () => save({ fontScale: Math.min(135, (curSettings.fontScale || 100) + 5) }));
      document.getElementById('scaleDown').addEventListener('click', () => save({ fontScale: Math.max(85, (curSettings.fontScale || 100) - 5) }));
      for (const btn of document.querySelectorAll('#modeSeg button')) {
        btn.addEventListener('click', () => save({ mode: btn.dataset.mode }));
      }
      for (const btn of document.querySelectorAll('#lhSeg button')) {
        btn.addEventListener('click', () => save({ lineHeight: Number(btn.dataset.lh) }));
      }
      document.getElementById('rescanBtn').addEventListener('click', () => api('/api/rescan', 'POST', {}));
      document.getElementById('resetBtn').addEventListener('click', async () => {
        const res = await api('/api/reset', 'POST', {});
        if (res.settings) applyState(await api('/api/status'));
      });
      document.getElementById('copyCmdBtn').addEventListener('click', () => {
        navigator.clipboard?.writeText(lastCmd).catch(() => {});
      });
      const triggerRelaunch = async (btn, idleLabel) => {
        if (activeNonce) return;
        forceShowManual = false;
        btn.disabled = true;
        btn.textContent = 'در حال ارسال دستور...';
        showFeedback('info', '۱/۴ در حال ارسال درخواست به اسکریپت مستقل ری‌استارت...');
        try {
          const res = await api('/api/relaunch', 'POST', {});
          if (!res || !res.ok || !res.scheduled) {
            btn.disabled = false;
            btn.textContent = idleLabel;
            showFeedback('err', 'خطا در شروع ری‌استارت خودکار: ' + ((res && (res.reason || res.error)) || 'نامشخص'), true);
            return;
          }
          activeNonce = res.nonce || 'active';
          relaunchStartedAt = Date.now();
          activeBtn = btn;
          activeIdleLabel = idleLabel;
          showFeedback('info', STAGE_LABELS['scheduled']);
          stopFastPoll();
          fastPollTimer = setInterval(() => { void poll(); }, 700);
          void poll();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = idleLabel;
          showFeedback('err', 'خطا در ارتباط با سرویس ری‌استارت: ' + ((err && err.message) || 'نامشخص'), true);
        }
      };

      document.getElementById('relaunchBtn').addEventListener('click', () => triggerRelaunch(document.getElementById('relaunchBtn'), 'راه‌اندازی مجدد برای فعال‌سازی'));
      document.getElementById('cleanupLegacyBtn').addEventListener('click', () => triggerRelaunch(document.getElementById('cleanupLegacyBtn'), 'پاکسازی پچ قدیمی و ری‌استارت'));

      const syncTheme = () => {
        try {
          const bg = getComputedStyle(document.body).backgroundColor || '';
          const m = bg.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
          if (m) {
            const lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
            document.documentElement.setAttribute('data-theme', lum > 0.55 ? 'light' : 'dark');
            return;
          }
        } catch {}
        document.documentElement.setAttribute('data-theme', 'dark');
      };
      syncTheme();
      window.addEventListener('message', (e) => {
        if (e.data && e.data.type === 'theme-change') setTimeout(syncTheme, 0);
      });

      const poll = async () => { try { applyState(await api('/api/status')); } catch {} };
      void poll();
      setInterval(poll, 3000);
    })();
  </script>
</body>
</html>`;
}

export function startSidecarWebUi({
  port = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0),
  token = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '',
  version = '3.0.0',
  getStatus,
  onSetSettings,
  onResetSettings,
  onRescan,
  onRelaunch,
  env = process.env,
  home = homedir()
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.resolve({ port: 0, close: async () => {} });
  }

  const preloadJs = findPreloadJs(env, home);
  const cleanToken = String(token || '').trim();

  const authorized = (req, url) => {
    if (!cleanToken) return false;
    const rawHeader = req.headers['x-sidecar-token'];
    const provided = String((Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) || url.searchParams.get('token') || '');
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(cleanToken, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const json = (res, status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);

    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(preloadJs);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderSidecarHtml({ version }));
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      if (!authorized(req, url)) return json(res, 401, { error: 'unauthorized' });

      if (req.method === 'GET' && url.pathname === '/api/status') {
        return json(res, 200, (await getStatus?.()) || {});
      }
      if (req.method === 'POST' && url.pathname === '/api/settings') {
        try {
          const body = await readJsonBody(req);
          const settings = await onSetSettings?.(body);
          return json(res, 200, { ok: true, settings });
        } catch (err) {
          return json(res, 400, { error: err.message });
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/reset') {
        const settings = await onResetSettings?.();
        return json(res, 200, { ok: true, settings });
      }
      if (req.method === 'POST' && url.pathname === '/api/rescan') {
        await onRescan?.();
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/relaunch') {
        const result = await onRelaunch?.();
        return json(res, 200, { ok: true, ...result });
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const boundPort = server.address()?.port || port;
      resolve({
        port: boundPort,
        close: () => new Promise(done => server.close(() => done()))
      });
    });
  });
}
