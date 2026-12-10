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
<html lang="fa" dir="rtl" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Persian RTL & Vazirmatn</title>
  <script src="/preload.js"></script>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;500;600&display=swap');
    :root,
    html[data-theme="dark"] {
      color-scheme: dark;
      --bg-canvas: #141415;
      --bg-surface: #19191b;
      --bg-raised: #232325;
      --bg-deep: #0f0f10;
      --fg-primary: #ededed;
      --fg-secondary: #a1a1a6;
      --fg-muted: #85858b;
      --border-hairline: rgba(237, 237, 237, 0.09);
      --border-strong: rgba(237, 237, 237, 0.16);
      --accent: #34d399;
      --accent-hover: #4ade80;
      --accent-fg: #051d14;
      --accent-soft: rgba(52, 211, 153, 0.14);
      --accent-border: rgba(52, 211, 153, 0.42);
      --status-ok: #4cc38a;
      --status-warn: #eab308;
      --status-err: #e5484d;
    }
    html[data-theme="light"] {
      color-scheme: light;
      --bg-canvas: #fafafa;
      --bg-surface: #ffffff;
      --bg-raised: #f4f4f5;
      --bg-deep: #f0f1f3;
      --fg-primary: #171717;
      --fg-secondary: #525252;
      --fg-muted: #6e6e73;
      --border-hairline: rgba(23, 23, 23, 0.10);
      --border-strong: rgba(23, 23, 23, 0.18);
      --accent: #047857;
      --accent-hover: #065f46;
      --accent-fg: #ffffff;
      --accent-soft: rgba(4, 120, 87, 0.10);
      --accent-border: rgba(4, 120, 87, 0.40);
      --status-ok: #16a34a;
      --status-warn: #a16207;
      --status-err: #dc2626;
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body {
      margin: 0;
      padding: 16px;
      direction: rtl;
      background: var(--background, var(--bg-canvas));
      color: var(--foreground, var(--fg-primary));
      font-family: 'Vazirmatn', 'Vazir', 'Tahoma', 'Segoe UI', system-ui, sans-serif;
      font-size: 13px;
      line-height: 1.65;
      letter-spacing: 0;
    }
    .card {
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      border-radius: 12px;
      padding: 16px;
      margin-bottom: 12px;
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
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      color: var(--fg-primary);
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--status-warn);
      flex-shrink: 0;
    }
    .dot[data-ok="1"] { background: var(--status-ok); }
    .version-meta {
      font-family: 'JetBrains Mono', Consolas, ui-monospace, monospace;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      color: var(--fg-muted);
      direction: ltr;
    }
    .muted {
      font-size: 13px;
      color: var(--fg-secondary);
      margin-top: 8px;
    }
    .btn {
      appearance: none;
      height: 32px;
      padding: 0 12px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-raised);
      color: var(--fg-primary);
      font-family: inherit;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
                  border-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
                  transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .btn:hover:not(:disabled) {
      border-color: var(--border-strong);
      background: var(--bg-deep);
    }
    .btn:active:not(:disabled) { transform: scale(0.98); }
    .btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: var(--accent-fg);
      font-weight: 600;
    }
    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    .cmd {
      margin-top: 8px;
      padding: 8px 12px;
      border-radius: 8px;
      background: var(--bg-deep);
      border: 1px solid var(--border-hairline);
      font-family: 'JetBrains Mono', Consolas, ui-monospace, monospace;
      font-size: 12px;
      color: var(--fg-secondary);
      direction: ltr;
      text-align: left;
      word-break: break-all;
    }
    .section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-top: 12px;
      margin-bottom: 8px;
    }
    .section-label {
      font-size: 13px;
      font-weight: 500;
      color: var(--fg-secondary);
      margin-top: 12px;
      margin-bottom: 8px;
    }
    .section-head .section-label { margin: 0; }
    .seg {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      padding: 4px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-deep);
      margin-bottom: 12px;
    }
    .seg button {
      border: 1px solid transparent;
      background: transparent;
      color: var(--fg-secondary);
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 500;
      height: 28px;
      padding: 0 8px;
      border-radius: 6px;
      cursor: pointer;
      transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
                  color 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .seg button[data-selected="1"] {
      background: var(--accent);
      color: var(--accent-fg);
      font-weight: 600;
    }
    select,
    input[type="text"] {
      width: 100%;
      height: 36px;
      padding: 0 12px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-raised);
      color: var(--fg-primary);
      font-family: inherit;
      font-size: 13px;
      margin-bottom: 12px;
    }
    input[type="text"][dir="ltr"] { text-align: end; }
    select option {
      background: var(--bg-surface);
      color: var(--fg-primary);
    }
    .toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 0;
    }
    .toggle-label {
      font-size: 13px;
      color: var(--fg-primary);
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .keycap {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      font-family: 'JetBrains Mono', Consolas, ui-monospace, monospace;
      font-size: 11px;
      color: var(--fg-muted);
      direction: ltr;
    }
    .keycap kbd {
      padding: 1px 6px;
      border-radius: 4px;
      border: 1px solid var(--border-strong);
      background: var(--bg-raised);
      color: var(--fg-secondary);
    }
    .switch-btn {
      appearance: none;
      position: relative;
      width: 36px;
      height: 20px;
      padding: 0;
      border-radius: 10px;
      border: 1px solid var(--border-strong);
      background: var(--bg-deep);
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1),
                  border-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .switch-btn::after {
      content: '';
      position: absolute;
      top: 2px;
      inset-inline-start: 2px;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--fg-secondary);
      transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1),
                  background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .switch-btn[aria-checked="true"] {
      background: var(--accent);
      border-color: var(--accent);
    }
    .switch-btn[aria-checked="true"]::after {
      transform: translateX(-16px);
      background: var(--accent-fg);
    }
    .actions { display: flex; gap: 8px; margin-top: 8px; }
    .actions .btn { flex: 1; }
    .legacy-box {
      margin-top: 12px;
      padding: 12px;
      border-radius: 8px;
      border: 1px solid rgba(234, 179, 8, 0.36);
      background: rgba(234, 179, 8, 0.10);
    }
    .legacy-text {
      font-size: 13px;
      margin-bottom: 8px;
      color: var(--fg-primary);
    }
    .feedback {
      margin-top: 12px;
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 13px;
      line-height: 1.55;
      border: 1px solid var(--border-hairline);
      background: var(--bg-raised);
    }
    .feedback[data-kind="info"] { border-color: rgba(234, 179, 8, 0.38); background: rgba(234, 179, 8, 0.10); }
    .feedback[data-kind="ok"] { border-color: var(--accent-border); background: var(--accent-soft); }
    .feedback[data-kind="err"] { border-color: rgba(229, 72, 77, 0.45); background: rgba(229, 72, 77, 0.12); }
    .scale-val {
      min-width: 44px;
      text-align: center;
      direction: ltr;
      font-family: 'JetBrains Mono', Consolas, ui-monospace, monospace;
      font-variant-numeric: tabular-nums;
      font-size: 13px;
      font-weight: 600;
      color: var(--accent);
    }
    button:focus-visible,
    select:focus-visible,
    input:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition-duration: 0.01ms !important; }
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="row-between">
      <div class="status-pill">
        <span id="dot" class="dot"></span>
        <span id="statusTitle">در حال بررسی وضعیت...</span>
      </div>
      <span class="version-meta">v${version}</span>
    </div>
    <div id="statusDesc" class="muted">پلاگین بومی <bdi>Antigravity</bdi> — مقاوم در برابر آپدیت</div>
    <div id="legacyBox" class="legacy-box" hidden>
      <div class="legacy-text">پچ قدیمی app.asar هنوز روی سیستم است و می‌تواند با پنل تداخل ایجاد کند.</div>
      <button id="cleanupLegacyBtn" class="btn btn-primary" type="button" style="width:100%;">پاکسازی پچ قدیمی app.asar و ری‌استارت</button>
    </div>
    <div id="relaunchBox" hidden style="margin-top:12px;">
      <div class="actions">
        <button id="relaunchBtn" class="btn btn-primary" type="button">راه‌اندازی مجدد برای فعال‌سازی</button>
        <button id="copyCmdBtn" class="btn" type="button">کپی دستور</button>
      </div>
      <div id="manualCmd" class="cmd"></div>
    </div>
    <div id="relaunchFeedback" class="feedback" hidden></div>
  </div>

  <div class="card">
    <div class="toggle-row">
      <span class="toggle-label" id="lblEnabled">
        <span>فعال بودن فارسی‌ساز و وزیرمتن</span>
        <span class="keycap"><kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd></span>
      </span>
      <button id="enabledChk" class="switch-btn" type="button" role="switch" aria-checked="true" aria-labelledby="lblEnabled"></button>
    </div>

    <div class="section-label">حالت تشخیص جهت متن</div>
    <div class="seg" id="modeSeg">
      <button type="button" data-mode="smart">هوشمند</button>
      <button type="button" data-mode="auto">خودکار</button>
      <button type="button" data-mode="force">همیشه راست</button>
    </div>

    <div class="section-label">فونت نمایش فارسی</div>
    <select id="fontSelect">
      <option value="Vazirmatn">Vazirmatn (وزیرمتن - پیشنهادی)</option>
      <option value="Estedad">Estedad (استعداد)</option>
      <option value="Shabnam">Shabnam (شبنم)</option>
      <option value="Sahel">Sahel (ساحل)</option>
      <option value="Mikhak">Mikhak (میخک)</option>
      <option value="Samim">Samim (صمیم)</option>
      <option value="Parastoo">Parastoo (پرستو)</option>
      <option value="Tanha">Tanha (تنها)</option>
      <option value="Vazir">Vazir (وزیر کلاسیک)</option>
      <option value="Tahoma">Tahoma</option>
      <option value="Segoe UI">Segoe UI</option>
      <option value="custom">فونت دلخواه نصب‌شده روی سیستم...</option>
    </select>
    <input id="customFontInput" type="text" placeholder="نام فونت (مثلاً IRANSansX)" hidden dir="ltr" />

    <div class="row-between" style="margin-bottom:8px;">
      <span>اندازه نوشتار فارسی</span>
      <div style="display:flex;align-items:center;gap:8px;">
        <button id="scaleDown" class="btn" type="button" aria-label="کاهش اندازه متن">−</button>
        <span id="scaleVal" class="scale-val">100%</span>
        <button id="scaleUp" class="btn" type="button" aria-label="افزایش اندازه متن">+</button>
      </div>
    </div>

    <div class="section-head">
      <span class="section-label">فاصله خطوط</span>
      <span id="lhVal" class="version-meta">1.85</span>
    </div>
    <div class="seg" id="lhSeg">
      <button type="button" data-lh="1.6">فشرده</button>
      <button type="button" data-lh="1.85">استاندارد</button>
      <button type="button" data-lh="2.1">باز</button>
    </div>

    <div class="toggle-row">
      <span class="toggle-label" id="lblDigits">نمایش اعداد فارسی (بدون تغییر کپی)</span>
      <button id="digitsChk" class="switch-btn" type="button" role="switch" aria-checked="false" aria-labelledby="lblDigits"></button>
    </div>
    <div class="toggle-row">
      <span class="toggle-label" id="lblInput">راست‌چین هوشمند کادر تایپ چت</span>
      <button id="inputChk" class="switch-btn" type="button" role="switch" aria-checked="true" aria-labelledby="lblInput"></button>
    </div>
    <div class="toggle-row">
      <span class="toggle-label" id="lblCode">ایزوله کردن کدهای درون‌خطی (<bdi>LTR</bdi>)</span>
      <button id="codeChk" class="switch-btn" type="button" role="switch" aria-checked="true" aria-labelledby="lblCode"></button>
    </div>

    <div class="section-label">بعد از به‌روزرسانی <bdi>Antigravity</bdi></div>
    <select id="recoverySelect">
      <option value="auto">فعال‌سازی دوباره خودکار (پیشنهادی)</option>
      <option value="prompt">قبل از ری‌استارت بپرس</option>
      <option value="off">فقط اصلاح شورتکات‌ها</option>
    </select>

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
        'launching-app': '۴/۴ در حال اجرای مجدد Antigravity با پلاگین بومی...',
        'waiting-debug-port': '۴/۴ Antigravity اجرا شد؛ در انتظار فعال شدن پورت دیباگ...'
      };

      const RECENT_MS = 15 * 60 * 1000;
      const guardianText = (g, pt, connected) => {
        if (!g) return '';
        const healed = g.lastHeal && g.lastHeal.updated > 0 ? (' ' + g.lastHeal.updated + ' شورتکات Antigravity اصلاح شد.') : '';
        if (connected) {
          if (g.lastUpdateRecoveredAt && Date.now() - g.lastUpdateRecoveredAt < RECENT_MS) {
            return 'Antigravity به‌روزرسانی شد و فارسی‌ساز به‌طور خودکار دوباره فعال شد.' + healed;
          }
          return healed.trim();
        }
        const d = g.lastDecision;
        if (!d) return healed.trim();
        if (d.action === 'auto-relaunch') return 'Antigravity به‌روزرسانی شده بود؛ برای فعال‌سازی دوباره، به‌طور خودکار ری‌استارت می‌شود...' + healed;
        if (d.action === 'prompt') return 'Antigravity بدون پورت دیباگ اجرا شده است. پیام ری‌استارت را تأیید کنید یا دکمه زیر را بزنید.' + healed;
        if (d.reason === 'deferred-to-powertools') return 'agy-powertools ری‌استارت بعد از آپدیت را مدیریت می‌کند؛ با تأیید پیام آن، فارسی‌ساز هم فعال می‌شود (یا دکمه زیر را بزنید).' + healed;
        if (d.reason === 'recovery-off') return 'ری‌استارت خودکار خاموش است؛ برای فعال‌سازی دکمه زیر را بزنید.' + healed;
        return healed.trim();
      };

      const RELAUNCH_REASONS = {
        'relaunch-in-progress': 'یک ری‌استارت دیگر (این پلاگین یا agy-powertools) در جریان است؛ چند لحظه صبر کنید.',
        'executable-not-found': 'فایل Antigravity.exe پیدا نشد.',
        'worker-launch-failed': 'اسکریپت ری‌استارت اجرا نشد.'
      };

      const setSwitch = (id, checked) => {
        const node = document.getElementById(id);
        if (node) node.setAttribute('aria-checked', checked ? 'true' : 'false');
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

        const gText = guardianText(data.guardian, data.powertools, Boolean(h.connected));
        if (h.connected) {
          dot.setAttribute('data-ok', '1');
          title.textContent = 'متصل و فعال (' + h.targetCount + ' پنجره)';
          desc.textContent = gText || 'بدون نیاز به دستکاری app.asar — بعد از آپدیت‌ها هم خودکار دوباره فعال می‌شود.';
          relaunchBox.hidden = !forceShowManual;
          if (forceShowManual) document.getElementById('manualCmd').textContent = lastCmd;
        } else {
          dot.setAttribute('data-ok', '0');
          title.textContent = h.debugPort === 'ready' ? 'در انتظار پنجره Antigravity...' : 'نیاز به یک‌بار راه‌اندازی با پورت دیباگ';
          desc.textContent = gText || 'بعد از این کار، شورتکات‌ها خودکار اصلاح می‌شوند و در آپدیت‌های بعدی هم فعال می‌ماند.';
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
              } else if (rs.portVerified === false) {
                showFeedback('info', 'Antigravity دوباره اجرا شد اما پورت دیباگ فعال نشد. Antigravity را کامل ببندید و با دستور زیر اجرا کنید.', true);
              } else {
                showFeedback('ok', 'پاکسازی و ری‌استارت با موفقیت انجام شد.');
              }
            } else if (rs.stage === 'failed') {
              finishRelaunchUi();
              showFeedback('err', 'خطا در ری‌استارت خودکار: ' + (rs.error || rs.restoreError || 'نامشخص'), true);
            } else if (rs.stage === 'scheduled' && elapsed > 8000) {
              finishRelaunchUi();
              showFeedback('info', 'اسکریپت ری‌استارت پاسخ نداد (احتمالاً محدودیت امنیتی ویندوز). لطفاً Antigravity را ببندید و فایل Uninstall-RTL.bat (یا دستور زیر) را اجرا کنید.', true);
            } else if (elapsed > 45000) {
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

        setSwitch('enabledChk', curSettings.enabled !== false);
        setSwitch('digitsChk', Boolean(curSettings.persianDigits));
        setSwitch('inputChk', curSettings.rtlInput !== false);
        setSwitch('codeChk', curSettings.isolateInlineCode !== false);

        document.getElementById('fontSelect').value = curSettings.font || 'Vazirmatn';
        document.getElementById('recoverySelect').value = curSettings.recovery || 'auto';
        const cf = document.getElementById('customFontInput');
        cf.hidden = curSettings.font !== 'custom';
        if (document.activeElement !== cf) cf.value = curSettings.customFont || '';
        document.getElementById('scaleVal').textContent = (curSettings.fontScale || 100) + '%';

        const lhNum = Number(curSettings.lineHeight || 1.85);
        document.getElementById('lhVal').textContent = lhNum.toFixed(2);

        for (const btn of document.querySelectorAll('#modeSeg button')) {
          btn.setAttribute('data-selected', btn.dataset.mode === curSettings.mode ? '1' : '0');
        }
        for (const btn of document.querySelectorAll('#lhSeg button')) {
          btn.setAttribute('data-selected', Math.abs(Number(btn.dataset.lh) - lhNum) < 0.01 ? '1' : '0');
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

      document.getElementById('enabledChk').addEventListener('click', () => save({ enabled: curSettings.enabled === false }));
      document.getElementById('digitsChk').addEventListener('click', () => save({ persianDigits: !curSettings.persianDigits }));
      document.getElementById('inputChk').addEventListener('click', () => save({ rtlInput: curSettings.rtlInput === false }));
      document.getElementById('codeChk').addEventListener('click', () => save({ isolateInlineCode: curSettings.isolateInlineCode === false }));
      document.getElementById('fontSelect').addEventListener('change', e => save({ font: e.target.value }));
      document.getElementById('recoverySelect').addEventListener('change', e => save({ recovery: e.target.value }));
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
            const why = (res && (res.reason || res.error)) || 'نامشخص';
            showFeedback(why === 'relaunch-in-progress' ? 'info' : 'err', RELAUNCH_REASONS[why] || ('خطا در شروع ری‌استارت خودکار: ' + why), why !== 'relaunch-in-progress');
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
      document.getElementById('cleanupLegacyBtn').addEventListener('click', () => triggerRelaunch(document.getElementById('cleanupLegacyBtn'), 'پاکسازی پچ قدیمی app.asar و ری‌استارت'));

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
