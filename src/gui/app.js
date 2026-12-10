(function () {
  'use strict';

  var tokenMeta = document.querySelector('meta[name="agy-rtl-token"]');
  var SESSION_TOKEN = tokenMeta ? tokenMeta.getAttribute('content') || '' : '';

  var PRESETS = {
    standard: {
      enabled: true,
      mode: 'smart',
      font: 'Vazirmatn',
      fontScale: 100,
      lineHeight: 1.85,
      persianDigits: false,
      rtlInput: true,
      isolateInlineCode: true
    },
    persian: {
      enabled: true,
      mode: 'smart',
      font: 'Vazirmatn',
      fontScale: 105,
      lineHeight: 1.85,
      persianDigits: true,
      rtlInput: true,
      isolateInlineCode: true
    },
    reading: {
      enabled: true,
      mode: 'smart',
      font: 'Vazirmatn',
      fontScale: 115,
      lineHeight: 2.05,
      persianDigits: false,
      rtlInput: true,
      isolateInlineCode: true
    },
    dev: {
      enabled: true,
      mode: 'auto',
      font: 'Vazirmatn',
      fontScale: 95,
      lineHeight: 1.65,
      persianDigits: false,
      rtlInput: true,
      isolateInlineCode: true
    }
  };

  var FONT_LABELS = {
    Vazirmatn: 'Vazirmatn (وزیرمتن · پیشنهادی)',
    Estedad: 'Estedad (استعداد)',
    Shabnam: 'Shabnam (شبنم)',
    Sahel: 'Sahel (ساحل)',
    Mikhak: 'Mikhak (میخک)',
    Samim: 'Samim (صمیم)',
    Parastoo: 'Parastoo (پرستو)',
    Tanha: 'Tanha (تنها)',
    Vazir: 'Vazir (وزیر کلاسیک)',
    IRANSansX: 'IRANSansX',
    IRANSans: 'IRANSans',
    'Yekan Bakh': 'Yekan Bakh',
    Tahoma: 'Tahoma',
    'Segoe UI': 'Segoe UI',
    custom: 'فونت دلخواه نصب‌شده روی سیستم...'
  };

  var PERSIAN_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

  var state = {
    sys: null,
    settings: {
      enabled: true,
      mode: 'smart',
      font: 'Vazirmatn',
      customFont: '',
      fontScale: 100,
      lineHeight: 1.85,
      persianDigits: false,
      rtlInput: true,
      isolateInlineCode: true,
      recovery: 'auto'
    },
    logs: [],
    activeNonce: '',
    relaunchTimer: null,
    uninstallArmTimer: null
  };

  function el(id) {
    return document.getElementById(id);
  }

  function toPersianDigits(str) {
    return String(str).replace(/[0-9]/g, function (d) {
      return String.fromCharCode(0x06F0 + Number(d));
    });
  }

  async function apiFetch(url, options) {
    var opts = options ? Object.assign({}, options) : {};
    var headers = Object.assign({}, opts.headers || {});
    if (SESSION_TOKEN) headers['x-agy-rtl-token'] = SESSION_TOKEN;
    if (opts.body && !headers['content-type']) headers['content-type'] = 'application/json';
    opts.headers = headers;
    var res = await fetch(url, opts);
    var data = await res.json().catch(function () { return { ok: false, error: 'پاسخ نامعتبر از سرور' }; });
    return { status: res.status, data: data };
  }

  function appendLogs(entries) {
    if (!Array.isArray(entries) || !entries.length) return;
    entries.forEach(function (item) {
      if (!item || !item.text) return;
      state.logs.push({
        level: item.level || 'info',
        text: String(item.text)
      });
    });
    if (state.logs.length > 80) {
      state.logs = state.logs.slice(-80);
    }
    renderLogs();
  }

  function renderLogs() {
    var host = el('log-list');
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    var tagMap = { info: 'INFO', ok: 'OK', warn: 'WARN', err: 'ERR' };
    state.logs.forEach(function (entry) {
      var row = document.createElement('div');
      row.className = 'log-row';
      row.setAttribute('data-level', entry.level || 'info');

      var tag = document.createElement('span');
      tag.className = 'log-tag';
      tag.textContent = '[' + (tagMap[entry.level] || 'INFO') + ']';

      var msg = document.createElement('span');
      msg.className = 'log-msg';
      msg.textContent = entry.text;

      row.appendChild(tag);
      row.appendChild(msg);
      host.appendChild(row);
    });
    host.scrollTop = host.scrollHeight;
  }

  function setActiveTab(tabName) {
    var isPreview = tabName === 'preview';
    el('tab-preview').setAttribute('aria-selected', isPreview ? 'true' : 'false');
    el('tab-logs').setAttribute('aria-selected', isPreview ? 'false' : 'true');
    el('panel-preview').hidden = !isPreview;
    el('panel-logs').hidden = isPreview;
  }

  function isFontInstalled(family) {
    if (!state.sys || !Array.isArray(state.sys.fonts)) return false;
    return state.sys.fonts.some(function (f) { return f.family === family && f.installed; });
  }

  function updateFontBadgeAndAction() {
    var family = state.settings.font;
    var badge = el('font-status-badge');
    var installBtn = el('btn-install-font');
    var customInput = el('inp-custom-font');
    var catalog = (state.sys && state.sys.freeCatalog) || {};

    customInput.hidden = family !== 'custom';
    if (family === 'custom') {
      badge.textContent = 'فونت دلخواه';
      badge.setAttribute('data-ok', '0');
      installBtn.hidden = true;
      return;
    }

    var installed = isFontInstalled(family);
    if (installed) {
      badge.textContent = 'نصب‌شده روی ویندوز';
      badge.setAttribute('data-ok', '1');
      installBtn.hidden = true;
    } else if (Object.prototype.hasOwnProperty.call(catalog, family)) {
      badge.textContent = 'نصب‌نشده';
      badge.setAttribute('data-ok', '0');
      installBtn.hidden = false;
    } else {
      badge.textContent = 'فونت سیستم';
      badge.setAttribute('data-ok', '0');
      installBtn.hidden = true;
    }
  }

  function populateFontSelect() {
    var sel = el('sel-font');
    if (!sel) return;
    var current = state.settings.font || 'Vazirmatn';
    var catalog = (state.sys && state.sys.freeCatalog) || {};
    var order = [
      'Vazirmatn', 'Estedad', 'Shabnam', 'Sahel', 'Mikhak', 'Samim', 'Parastoo', 'Tanha',
      'Vazir', 'IRANSansX', 'IRANSans', 'Yekan Bakh', 'Tahoma', 'Segoe UI', 'custom'
    ];
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    order.forEach(function (fam) {
      var opt = document.createElement('option');
      opt.value = fam;
      var baseLabel = FONT_LABELS[fam] || fam;
      if (fam !== 'custom') {
        if (isFontInstalled(fam)) {
          opt.textContent = baseLabel + ' — نصب‌شده';
        } else if (Object.prototype.hasOwnProperty.call(catalog, fam)) {
          opt.textContent = baseLabel + ' — قابل نصب';
        } else {
          opt.textContent = baseLabel;
        }
      } else {
        opt.textContent = baseLabel;
      }
      sel.appendChild(opt);
    });
    sel.value = current;
  }

  function loadPreviewFontFace(family) {
    var styleEl = el('preview-font-face');
    if (!styleEl) return;
    if (!family || family === 'custom' || !isFontInstalled(family)) {
      styleEl.textContent = '';
      return;
    }
    var safeFamily = family.replace(/[^a-zA-Z0-9 _-]/g, '');
    var q = '?family=' + encodeURIComponent(family) + '&token=' + encodeURIComponent(SESSION_TOKEN);
    styleEl.textContent = [
      '@font-face {',
      '  font-family: "AgyPreviewFont";',
      '  src: url("/api/font' + q + '&weight=400");',
      '  font-weight: 400;',
      '  font-style: normal;',
      '}',
      '@font-face {',
      '  font-family: "AgyPreviewFont";',
      '  src: url("/api/font' + q + '&weight=600");',
      '  font-weight: 600;',
      '  font-style: normal;',
      '}',
      '/* ' + safeFamily + ' */'
    ].join('\n');
  }

  function applyComposerDirection() {
    var input = el('pv-composer-input');
    if (!input) return;
    if (!state.settings.enabled || !state.settings.rtlInput) {
      input.dir = 'ltr';
      input.style.textAlign = 'left';
      return;
    }
    if (state.settings.mode === 'force') {
      input.dir = 'rtl';
      input.style.textAlign = 'right';
      return;
    }
    var val = input.value || '';
    var hasFa = PERSIAN_RE.test(val);
    input.dir = hasFa ? 'rtl' : 'ltr';
    input.style.textAlign = hasFa ? 'right' : 'left';
  }

  function applyPreview() {
    var mockup = el('agy-mockup');
    if (!mockup) return;
    var s = state.settings;
    mockup.setAttribute('data-enabled', s.enabled ? '1' : '0');
    mockup.setAttribute('data-mode', s.mode || 'smart');
    mockup.setAttribute('data-fa-digits', s.persianDigits ? '1' : '0');
    mockup.setAttribute('data-isolate-code', s.isolateInlineCode ? '1' : '0');

    var chosen = s.font === 'custom'
      ? (s.customFont && s.customFont.trim() ? "'" + s.customFont.trim().replace(/['"]/g, '') + "'" : "'Vazirmatn'")
      : (isFontInstalled(s.font) ? "'AgyPreviewFont', '" + s.font + "'" : "'" + s.font + "'");
    mockup.style.setProperty('--pv-font', chosen + ", 'Vazirmatn', 'Tahoma', system-ui, sans-serif");
    mockup.style.setProperty('--pv-scale', String((s.fontScale || 100) / 100));
    mockup.style.setProperty('--pv-lh', String(s.lineHeight || 1.85));

    var chip = el('pv-toolbar-chip');
    if (chip) {
      chip.textContent = s.enabled ? 'فارسی' : 'غیرفعال';
    }

    var nums = mockup.querySelectorAll('.pv-num');
    nums.forEach(function (node) {
      var raw = node.getAttribute('data-raw') || node.textContent;
      if (!node.getAttribute('data-raw')) node.setAttribute('data-raw', raw);
      node.textContent = s.enabled && s.persianDigits ? toPersianDigits(raw) : raw;
    });

    applyComposerDirection();
  }

  function syncPresetHighlight() {
    var s = state.settings;
    document.querySelectorAll('.preset-btn').forEach(function (btn) {
      var key = btn.getAttribute('data-preset');
      var p = PRESETS[key];
      var match = Boolean(
        p &&
        p.enabled === s.enabled &&
        p.mode === s.mode &&
        p.font === s.font &&
        p.fontScale === s.fontScale &&
        Number(p.lineHeight) === Number(s.lineHeight) &&
        p.persianDigits === s.persianDigits
      );
      btn.setAttribute('aria-pressed', match ? 'true' : 'false');
    });
  }

  function syncControlsFromSettings() {
    var s = state.settings;
    el('sel-font').value = s.font || 'Vazirmatn';
    var customInput = el('inp-custom-font');
    if (document.activeElement !== customInput) {
      customInput.value = s.customFont || '';
    }

    el('rng-scale').value = String(s.fontScale || 100);
    el('val-scale').textContent = (s.fontScale || 100) + '%';

    var lh = Number(s.lineHeight || 1.85).toFixed(2);
    el('rng-lh').value = lh;
    el('val-lh').textContent = lh;

    document.querySelectorAll('.seg-btn[data-field="mode"]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-val') === s.mode ? 'true' : 'false');
    });
    document.querySelectorAll('.seg-btn[data-field="recovery"]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-val') === s.recovery ? 'true' : 'false');
    });
    document.querySelectorAll('.switch-btn[data-bool]').forEach(function (btn) {
      var field = btn.getAttribute('data-bool');
      btn.setAttribute('aria-checked', s[field] ? 'true' : 'false');
    });

    updateFontBadgeAndAction();
    loadPreviewFontFace(s.font);
    syncPresetHighlight();
    applyPreview();
  }

  function renderSystemState(sys) {
    if (!sys) return;
    state.sys = sys;
    el('app-version').textContent = 'v' + (sys.version || '3.1.0');

    // Header pills
    var dotDesktop = el('dot-desktop');
    var txtDesktop = el('txt-desktop');
    if (!sys.desktop.exeExists) {
      dotDesktop.setAttribute('data-state', 'err');
      txtDesktop.textContent = 'Antigravity یافت نشد';
    } else if (sys.desktop.running) {
      dotDesktop.setAttribute('data-state', 'ok');
      txtDesktop.textContent = 'Antigravity در حال اجرا';
    } else {
      dotDesktop.setAttribute('data-state', 'warn');
      txtDesktop.textContent = 'Antigravity آماده اجرا';
    }

    var dotPlugin = el('dot-plugin');
    var txtPlugin = el('txt-plugin');
    if (sys.plugin.installed) {
      dotPlugin.setAttribute('data-state', 'ok');
      txtPlugin.textContent = 'پلاگین بومی نصب و فعال (v' + (sys.plugin.installedVersion || sys.version) + ')';
    } else {
      dotPlugin.setAttribute('data-state', 'warn');
      txtPlugin.textContent = 'پلاگین نصب‌نشده';
    }

    var dotCdp = el('dot-cdp');
    var txtCdp = el('txt-cdp');
    if (sys.cdp.status === 'ready') {
      dotCdp.setAttribute('data-state', 'ok');
      txtCdp.textContent = 'CDP فعال (' + sys.cdp.targetCount + ' پنجره)';
    } else if (sys.cdp.status === 'stale') {
      dotCdp.setAttribute('data-state', 'warn');
      txtCdp.textContent = 'نیاز به ری‌استارت دیباگ';
    } else {
      dotCdp.setAttribute('data-state', 'warn');
      txtCdp.textContent = sys.desktop.running ? 'CDP غیرفعال' : 'در انتظار اجرا';
    }

    // Legacy banner
    el('legacy-banner').hidden = !sys.desktop.legacyAsarPatched;

    // Advanced metadata
    el('meta-plugin-dir').textContent = sys.plugin.installDir || '—';
    el('meta-data-dir').textContent = sys.plugin.dataDir || '—';
    el('meta-exe-path').textContent = sys.desktop.exePath || 'یافت نشد';
    el('meta-powertools').textContent = sys.powertools.enabled
      ? 'فعال (همزیستی خودکار)'
      : (sys.powertools.installed ? 'نصب اما غیرفعال' : 'نصب‌نشده');
    el('meta-manual-cmd').textContent = sys.desktop.manualCommand || '—';

    // Conditional Antigravity IDE section
    var ideSec = el('ide-section');
    if (sys.ide && sys.ide.installed) {
      ideSec.hidden = false;
      var ideBadge = el('ide-status-badge');
      ideBadge.textContent = sys.ide.patched ? 'پچ‌شده' : 'پچ‌نشده';
      ideBadge.setAttribute('data-ok', sys.ide.patched ? '1' : '0');
      el('btn-ide-patch').disabled = !sys.ide.pythonAvailable;
      el('btn-ide-restore').disabled = !sys.ide.pythonAvailable;
    } else {
      ideSec.hidden = true;
    }

    // Primary & launch button labels
    el('txt-install-btn').textContent = sys.plugin.installed
      ? (sys.cdp.status === 'ready' ? 'ذخیره و اعمال زنده' : 'به‌روزرسانی و ذخیره')
      : 'نصب و فعال‌سازی';

    el('txt-launch-btn').textContent = sys.desktop.running
      ? 'ری‌استارت با پورت دیباگ'
      : 'اجرای Antigravity';

    populateFontSelect();
    syncControlsFromSettings();
  }

  function startRelaunchPolling() {
    if (state.relaunchTimer) clearInterval(state.relaunchTimer);
    var startedAt = Date.now();
    var lastStage = '';
    var stageLabels = {
      scheduled: '۱/۴ درخواست ثبت شد؛ در انتظار شروع اسکریپت مستقل...',
      'worker-started': '۱/۴ اسکریپت مستقل فعال شد؛ آماده بستن پنجره‌ها...',
      'closing-app': '۲/۴ در حال بستن Antigravity...',
      'restoring-asar': '۳/۴ در حال پاکسازی بکاپ قدیمی app.asar...',
      'launching-app': '۴/۴ در حال اجرای مجدد با پورت دیباگ...',
      'waiting-debug-port': '۴/۴ برنامه اجرا شد؛ در انتظار فعال شدن CDP...'
    };

    state.relaunchTimer = setInterval(async function () {
      var resp = await apiFetch('/api/state');
      if (resp.status !== 200 || !resp.data) return;
      renderSystemState(resp.data);
      var rs = resp.data.relaunchStatus;
      if (rs && rs.stage && rs.stage !== lastStage) {
        lastStage = rs.stage;
        if (stageLabels[rs.stage]) {
          appendLogs([{ level: 'info', text: stageLabels[rs.stage] }]);
        }
      }
      if (rs && (rs.stage === 'done' || rs.stage === 'failed')) {
        clearInterval(state.relaunchTimer);
        state.relaunchTimer = null;
        appendLogs([{
          level: rs.ok ? 'ok' : 'err',
          text: rs.ok ? 'راه‌اندازی مجدد با پورت دیباگ با موفقیت تکمیل شد.' : ('خطا در راه‌اندازی مجدد: ' + (rs.error || 'نامشخص'))
        }]);
      } else if (Date.now() - startedAt > 40000) {
        clearInterval(state.relaunchTimer);
        state.relaunchTimer = null;
        appendLogs([{ level: 'warn', text: 'زمان انتظار بررسی وضعیت ری‌استارت به پایان رسید.' }]);
      }
    }, 850);
  }

  async function invokeAction(action, extra) {
    var payload = Object.assign({
      action: action,
      settings: state.settings,
      configureShortcuts: el('chk-shortcuts-on-install').checked,
      includeIde: el('chk-include-ide') ? el('chk-include-ide').checked : false
    }, extra || {});

    var resp = await apiFetch('/api/action', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (resp.data && Array.isArray(resp.data.logs)) {
      appendLogs(resp.data.logs);
    }
    if (resp.data && resp.data.state) {
      renderSystemState(resp.data.state);
    }
    if (action === 'relaunch' && resp.data && resp.data.ok) {
      startRelaunchPolling();
    }
    return resp;
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('agy_rtl_gui_theme', theme); } catch (_) {}
  }

  function initTheme() {
    var saved = 'dark';
    try { saved = localStorage.getItem('agy_rtl_gui_theme') || 'dark'; } catch (_) {}
    applyTheme(saved === 'light' ? 'light' : 'dark');
    el('btn-theme').addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme');
      applyTheme(cur === 'light' ? 'dark' : 'light');
    });
  }

  function bindEvents() {
    // Tabs
    el('tab-preview').addEventListener('click', function () { setActiveTab('preview'); });
    el('tab-logs').addEventListener('click', function () { setActiveTab('logs'); });

    // Presets
    document.querySelectorAll('.preset-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var preset = PRESETS[btn.getAttribute('data-preset')];
        if (!preset) return;
        state.settings = Object.assign({}, state.settings, preset);
        syncControlsFromSettings();
      });
    });

    // Font selection & custom font
    el('sel-font').addEventListener('change', function (e) {
      state.settings.font = e.target.value;
      syncControlsFromSettings();
    });
    el('inp-custom-font').addEventListener('input', function (e) {
      state.settings.customFont = e.target.value;
      applyPreview();
    });

    // Install free font
    el('btn-install-font').addEventListener('click', async function () {
      var btn = el('btn-install-font');
      var family = state.settings.font;
      btn.disabled = true;
      btn.textContent = 'در حال دریافت و نصب...';
      setActiveTab('logs');
      appendLogs([{ level: 'info', text: 'در حال دریافت فونت ' + family + ' از گیت‌هاب و نصب در ویندوز...' }]);
      try {
        var resp = await apiFetch('/api/install-font', {
          method: 'POST',
          body: JSON.stringify({ family: family })
        });
        if (resp.status === 200 && resp.data && resp.data.ok) {
          appendLogs([{ level: 'ok', text: 'فونت ' + family + ' نصب شد (' + (resp.data.installed || []).length + ' فایل).' }]);
          if (resp.data.state) renderSystemState(resp.data.state);
        } else {
          appendLogs([{ level: 'err', text: 'خطا در نصب فونت: ' + ((resp.data && resp.data.error) || 'نامشخص') }]);
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'نصب فونت برای ویندوز';
      }
    });

    // Segmented buttons
    document.querySelectorAll('.seg-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var field = btn.getAttribute('data-field');
        var val = btn.getAttribute('data-val');
        if (field && val) {
          state.settings[field] = val;
          syncControlsFromSettings();
        }
      });
    });

    // Ranges
    el('rng-scale').addEventListener('input', function (e) {
      state.settings.fontScale = Number(e.target.value);
      el('val-scale').textContent = state.settings.fontScale + '%';
      syncPresetHighlight();
      applyPreview();
    });
    el('rng-lh').addEventListener('input', function (e) {
      state.settings.lineHeight = Number(e.target.value);
      el('val-lh').textContent = Number(state.settings.lineHeight).toFixed(2);
      syncPresetHighlight();
      applyPreview();
    });

    // Switches
    document.querySelectorAll('.switch-btn[data-bool]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var field = btn.getAttribute('data-bool');
        state.settings[field] = !state.settings[field];
        syncControlsFromSettings();
      });
    });

    // Live interactive composer
    el('pv-composer-input').addEventListener('input', applyComposerDirection);

    // Primary action buttons
    el('btn-install').addEventListener('click', async function () {
      var btn = el('btn-install');
      btn.disabled = true;
      setActiveTab('logs');
      try {
        await invokeAction('install');
      } finally {
        btn.disabled = false;
      }
    });

    el('btn-launch').addEventListener('click', async function () {
      var btn = el('btn-launch');
      btn.disabled = true;
      setActiveTab('logs');
      try {
        var isRunning = Boolean(state.sys && state.sys.desktop && state.sys.desktop.running);
        await invokeAction(isRunning ? 'relaunch' : 'launch');
      } finally {
        btn.disabled = false;
      }
    });

    el('btn-dry-run').addEventListener('click', async function () {
      setActiveTab('logs');
      await invokeAction('dry-run');
    });

    el('btn-cleanup-legacy').addEventListener('click', async function () {
      setActiveTab('logs');
      await invokeAction('relaunch');
    });

    // Two-step inline confirm for uninstall
    el('btn-uninstall').addEventListener('click', async function () {
      var btn = el('btn-uninstall');
      if (btn.getAttribute('data-confirm') !== '1') {
        btn.setAttribute('data-confirm', '1');
        btn.textContent = 'تأیید حذف پلاگین';
        clearTimeout(state.uninstallArmTimer);
        state.uninstallArmTimer = setTimeout(function () {
          btn.removeAttribute('data-confirm');
          btn.textContent = 'حذف پلاگین';
        }, 3500);
        return;
      }
      clearTimeout(state.uninstallArmTimer);
      btn.removeAttribute('data-confirm');
      btn.textContent = 'حذف پلاگین';
      setActiveTab('logs');
      await invokeAction('uninstall', {
        restoreIde: el('chk-include-ide') ? el('chk-include-ide').checked : false
      });
    });

    // Advanced buttons
    el('btn-heal-shortcuts').addEventListener('click', function () {
      setActiveTab('logs');
      void invokeAction('heal-shortcuts');
    });

    el('btn-copy-cmd').addEventListener('click', function () {
      var cmd = el('meta-manual-cmd').textContent || '';
      if (cmd && navigator.clipboard) {
        navigator.clipboard.writeText(cmd).then(function () {
          appendLogs([{ level: 'info', text: 'دستور اجرا در کلیپ‌بورد کپی شد.' }]);
        }).catch(function () {});
      }
    });

    el('btn-ide-patch').addEventListener('click', function () {
      setActiveTab('logs');
      void invokeAction('ide-patch');
    });

    el('btn-ide-restore').addEventListener('click', function () {
      setActiveTab('logs');
      void invokeAction('ide-restore');
    });

    // Logs toolbar
    el('btn-refresh-status').addEventListener('click', function () {
      void invokeAction('status');
    });

    el('btn-copy-logs').addEventListener('click', function () {
      var text = state.logs.map(function (l) {
        return '[' + String(l.level || 'info').toUpperCase() + '] ' + l.text;
      }).join('\n');
      if (text && navigator.clipboard) {
        navigator.clipboard.writeText(text).then(function () {
          appendLogs([{ level: 'info', text: 'گزارش اجرا در کلیپ‌بورد کپی شد.' }]);
        }).catch(function () {});
      }
    });
  }

  async function bootstrap() {
    initTheme();
    bindEvents();
    var resp = await apiFetch('/api/action', {
      method: 'POST',
      body: JSON.stringify({ action: 'status' })
    });
    if (resp.data && resp.data.state) {
      if (resp.data.state.settings) {
        state.settings = Object.assign({}, state.settings, resp.data.state.settings);
      }
      renderSystemState(resp.data.state);
    }
    if (resp.data && Array.isArray(resp.data.logs)) {
      appendLogs(resp.data.logs);
    }
  }

  void bootstrap();
})();
