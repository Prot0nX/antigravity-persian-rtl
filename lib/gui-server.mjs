// ===== DEPENDENCIES / IMPORTS =====
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pushSettingsOnce } from './cdp-host.mjs';
import {
  buildCleanTargetEnv,
  configureShortcuts,
  DEBUG_FLAG,
  resolveAntigravityExecutable,
  scheduleRelaunchWithDebugPort
} from './launcher.mjs';
import { installPlugin, pluginInstallDir, uninstallPlugin } from './lifecycle.mjs';
import { createSettingsStore, dataDirPath, sanitizeSettings } from './settings.mjs';
import {
  detectAntigravityIde,
  FREE_FONT_CATALOG,
  inspectAntigravitySystem,
  isAllowedFontPath
} from './system-detect.mjs';

// ===== CONFIGURATION =====
const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_GUI_DIR = join(DEFAULT_ROOT, 'src', 'gui');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf'
});

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'"
].join('; ');

const MAX_JSON_BYTES = 65536;
const TMP_PROFILE_PREFIX = 'agy-rtl-gui-';

// ===== HELPERS =====
function securityHeaders(extra = {}) {
  return {
    'Content-Security-Policy': CSP_HEADER,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    ...extra
  };
}

export function isValidHost(hostHeader, boundPort = 0) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const h = hostHeader.trim().toLowerCase();
  if (h === '127.0.0.1' || h === 'localhost') return true;
  if (boundPort) {
    return h === `127.0.0.1:${boundPort}` || h === `localhost:${boundPort}`;
  }
  return /^(127\.0\.0\.1|localhost):\d{1,5}$/.test(h);
}

export function isSameOriginRequest(req, boundPort = 0) {
  const secSite = req.headers['sec-fetch-site'];
  if (typeof secSite === 'string' && secSite.toLowerCase() === 'cross-site') {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  const lower = String(origin).trim().toLowerCase();
  if (boundPort) {
    return lower === `http://127.0.0.1:${boundPort}` || lower === `http://localhost:${boundPort}`;
  }
  return /^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(lower);
}

export function hasValidToken(req, expectedToken, queryToken = '') {
  const rawHeader = req.headers['x-agy-rtl-token'];
  const headerVal = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const provided = String(headerVal || queryToken || '');
  if (!provided || !expectedToken) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(String(expectedToken), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, securityHeaders({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }));
  res.end(body);
}

function readJsonBody(req, maxBytes = MAX_JSON_BYTES) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        rejectBody(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolveBody(text ? JSON.parse(text) : {});
      } catch (err) {
        rejectBody(err);
      }
    });
    req.on('error', rejectBody);
  });
}

function sanitizePublicState(sys) {
  if (!sys || typeof sys !== 'object') return sys;
  const { fontFiles: _hidden, ...rest } = sys;
  return rest;
}

function getFontInstallPsScript() {
  return [
    '$ErrorActionPreference = "Stop"',
    '$repo = $env:AGY_RTL_FONT_REPO',
    '$family = $env:AGY_RTL_FONT_FAMILY',
    '[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12',
    '$headers = @{ "User-Agent" = "antigravity-persian-rtl-gui" }',
    '$rel = Invoke-RestMethod -Uri ("https://api.github.com/repos/" + $repo + "/releases/latest") -Headers $headers -TimeoutSec 25',
    '$asset = $rel.assets | Where-Object { $_.name -match "\\.zip$" -and $_.name -notmatch "(webfont|woff|src|source)" } | Select-Object -First 1',
    'if (-not $asset) { $asset = $rel.assets | Where-Object { $_.name -match "\\.zip$" } | Select-Object -First 1 }',
    'if (-not $asset) { throw "No ZIP release asset found for $family." }',
    'if ($asset.browser_download_url -notmatch "^https://(github\\.com|objects\\.githubusercontent\\.com|release-assets\\.githubusercontent\\.com)/") { throw "Blocked untrusted font download URL." }',
    '$tmp = Join-Path $env:TEMP ("agy-rtl-font-" + [guid]::NewGuid().ToString("N"))',
    'New-Item -ItemType Directory -Path $tmp -Force | Out-Null',
    'try {',
    '  $zipPath = Join-Path $tmp "font.zip"',
    '  $extDir = Join-Path $tmp "extract"',
    '  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zipPath -Headers $headers -TimeoutSec 60',
    '  Expand-Archive -Path $zipPath -DestinationPath $extDir -Force',
    '  $all = @(Get-ChildItem -Path $extDir -Recurse -File -Include *.ttf,*.otf | Where-Object { $_.FullName -notmatch "\\\\(web|woff|variable|hinted-?off)\\\\" })',
    '  $picks = @($all | Where-Object { $_.Name -match "^" + [regex]::Escape($family) + "[-_ ]?(Regular|Medium|SemiBold|Bold|Light|Variable|\\[wght\\])?\\.(ttf|otf)$" })',
    '  if ($picks.Count -eq 0) { $picks = @($all | Where-Object { $_.Name -notmatch "(FD|NL|Digits|UI)" } | Select-Object -First 6) }',
    '  if ($picks.Count -eq 0) { $picks = @($all | Select-Object -First 6) }',
    '  if ($picks.Count -eq 0) { throw "No TTF/OTF files found in release archive." }',
    '  $destDir = Join-Path $env:LOCALAPPDATA "Microsoft\\Windows\\Fonts"',
    '  New-Item -ItemType Directory -Path $destDir -Force | Out-Null',
    '  $regKey = "HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"',
    '  if (-not (Test-Path $regKey)) { New-Item -Path $regKey -Force | Out-Null }',
    '  $installed = @()',
    '  foreach ($f in $picks) {',
    '    $dst = Join-Path $destDir $f.Name',
    '    Copy-Item -LiteralPath $f.FullName -Destination $dst -Force',
    '    $tag = [IO.Path]::GetFileNameWithoutExtension($f.Name) + " (TrueType)"',
    '    Set-ItemProperty -Path $regKey -Name $tag -Value $dst -Force',
    '    $installed += $f.Name',
    '  }',
    '  Add-Type -TypeDefinition "using System; using System.Runtime.InteropServices; public class AgyFontNotify { [DllImport(\\"gdi32.dll\\")] public static extern int AddFontResource(string lpFilename); [DllImport(\\"user32.dll\\")] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult); }"',
    '  foreach ($fn in $installed) { [void][AgyFontNotify]::AddFontResource((Join-Path $destDir $fn)) }',
    '  $out = [IntPtr]::Zero',
    '  [void][AgyFontNotify]::SendMessageTimeout([IntPtr]0xffff, 0x001D, [IntPtr]0, [IntPtr]0, 2, 1000, [ref]$out)',
    '  Write-Output (@{ installed = $installed; tag = $rel.tag_name } | ConvertTo-Json -Compress)',
    '} finally {',
    '  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue',
    '}'
  ].join('\n');
}

function runIdeCommand(sourceDir, subArgs) {
  const pyScript = join(sourceDir, 'antigravity_rtl.py');
  if (!existsSync(pyScript)) {
    return { ok: false, output: 'فایل antigravity_rtl.py پیدا نشد.' };
  }
  try {
    const out = execFileSync('python', [pyScript, ...subArgs], {
      cwd: sourceDir,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000
    });
    return { ok: true, output: String(out || '').trim() };
  } catch (err) {
    return { ok: false, output: (err?.stderr || err?.message || 'خطای اجرای Python').toString().trim() };
  }
}

// ===== SERVICES / CORE LOGIC =====
export async function installFreeFont(family, { platform = process.platform } = {}) {
  if (!family || !Object.prototype.hasOwnProperty.call(FREE_FONT_CATALOG, family)) {
    return { status: 400, payload: { ok: false, error: `فونت پشتیبانی‌نشده: ${family || ''}` } };
  }
  if (platform !== 'win32') {
    return { status: 400, payload: { ok: false, error: 'نصب خودکار فونت فقط در ویندوز پشتیبانی می‌شود.' } };
  }
  const entry = FREE_FONT_CATALOG[family];
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', getFontInstallPsScript()],
      {
        encoding: 'utf8',
        env: { ...process.env, AGY_RTL_FONT_REPO: entry.repo, AGY_RTL_FONT_FAMILY: family },
        timeout: 90000,
        windowsHide: true
      }
    ).trim();
    const parsed = out ? JSON.parse(out) : { installed: [] };
    return {
      status: 200,
      payload: { ok: true, family, installed: parsed.installed || [], tag: parsed.tag || '' }
    };
  } catch (err) {
    return {
      status: 500,
      payload: { ok: false, error: err?.message ? err.message : String(err) }
    };
  }
}

function buildStatusLogs(st) {
  const logs = [];
  logs.push({
    level: st.desktop.exeExists ? 'info' : 'warn',
    text: st.desktop.exeExists
      ? `مسیر Antigravity Desktop شناسایی شد (${st.desktop.running ? 'در حال اجرا' : 'بسته'}).`
      : 'فایل Antigravity.exe در مسیرهای استاندارد پیدا نشد.'
  });
  logs.push({
    level: st.plugin.installed ? 'ok' : 'warn',
    text: st.plugin.installed
      ? `پلاگین بومی نصب است (v${st.plugin.installedVersion || st.version})${st.plugin.upToDate ? '' : ' — نسخه جدیدتر آماده نصب است'}.`
      : 'پلاگین بومی هنوز در پوشه تنظیمات Antigravity نصب نشده است.'
  });
  if (st.cdp.status === 'ready') {
    logs.push({
      level: 'ok',
      text: `پورت دیباگ CDP روی 127.0.0.1:${st.cdp.port} فعال است (${st.cdp.targetCount} پنجره متصل).`
    });
  } else if (st.cdp.status === 'stale') {
    logs.push({
      level: 'warn',
      text: 'پورت دیباگ غیرفعال است (Antigravity احتمالاً بدون --remote-debugging-port=0 اجرا شده).'
    });
  } else if (st.cdp.status !== 'skipped') {
    logs.push({
      level: 'info',
      text: st.desktop.running
        ? 'پورت دیباگ CDP شناسایی نشد؛ برای فعال‌سازی یک‌بار ری‌استارت با پورت دیباگ لازم است.'
        : 'Antigravity در حال اجرا نیست؛ با اجرای برنامه، Sidecar به‌طور خودکار فعال می‌شود.'
    });
  }
  logs.push({
    level: 'info',
    text: `حالت نگهبان آپدیت: ${st.guardian.recoveryMode}${st.powertools.enabled ? ' (همزیستی فعال با agy-powertools)' : ''}.`
  });
  if (st.desktop.legacyAsarPatched) {
    logs.push({
      level: 'warn',
      text: 'بکاپ قدیمی app.asar.orig.bak وجود دارد؛ برای جلوگیری از تداخل، پاکسازی پچ قدیمی پیشنهاد می‌شود.'
    });
  }
  if (st.ide.installed) {
    logs.push({
      level: st.ide.patched ? 'ok' : 'info',
      text: `Antigravity IDE شناسایی شد (${st.ide.patched ? 'پچ‌شده' : 'پچ‌نشده'}).`
    });
  }
  return logs;
}

export async function runGuiAction(body, ctx = {}) {
  const sourceDir = ctx.sourceDir || DEFAULT_ROOT;
  const home = ctx.home || homedir();
  const env = ctx.env || process.env;
  const platform = ctx.platform || process.platform;
  const skipProbes = Boolean(ctx.skipSystemProbes);

  const action = String(body?.action || '').trim();
  const dataDir = dataDirPath(home);
  const store = createSettingsStore(dataDir);
  const incomingSettings = body?.settings && typeof body.settings === 'object' ? body.settings : null;
  const nextSettings = incomingSettings ? sanitizeSettings({ ...store.get(), ...incomingSettings }) : store.get();

  const collect = () => inspectAntigravitySystem({
    sourceDir,
    home,
    env,
    platform,
    skipProcessCheck: skipProbes,
    skipFontScan: skipProbes,
    skipCdpProbe: skipProbes
  });

  if (action === 'status') {
    const st = await collect();
    return { ok: true, action, logs: buildStatusLogs(st), state: sanitizePublicState(st) };
  }

  if (action === 'dry-run') {
    const st = await collect();
    const destDir = pluginInstallDir(home);
    const logs = [
      { level: 'info', text: 'حالت شبیه‌سازی (Dry-Run): هیچ فایلی روی سیستم تغییر نمی‌کند.' },
      { level: 'info', text: `مقصد نصب پلاگین بومی: ${destDir}` },
      {
        level: 'info',
        text: `تنظیمات پیشنهادی: حالت=${nextSettings.mode}، فونت=${nextSettings.font === 'custom' ? nextSettings.customFont || 'custom' : nextSettings.font}، اندازه=${nextSettings.fontScale}%، فاصله خط=${nextSettings.lineHeight}`
      },
      {
        level: st.cdp.status === 'ready' ? 'ok' : 'warn',
        text: st.cdp.status === 'ready'
          ? `پس از ذخیره، تنظیمات فوراً روی ${st.cdp.targetCount} پنجره باز Antigravity اعمال می‌شوند.`
          : 'در حال حاضر پنجره دارای پورت دیباگ باز نیست؛ شورتکات‌ها در نصب واقعی ترمیم می‌شوند.'
      }
    ];
    if (st.desktop.legacyAsarPatched) {
      logs.push({ level: 'warn', text: 'فایل قدیمی app.asar.orig.bak شناسایی شد و در صورت ری‌استارت پاکسازی می‌شود.' });
    }
    if (body?.includeIde && st.ide.installed) {
      logs.push({
        level: st.ide.pythonAvailable ? 'info' : 'warn',
        text: st.ide.pythonAvailable
          ? 'پچ اختیاری Antigravity IDE در نصب واقعی اعمال خواهد شد.'
          : 'Antigravity IDE شناسایی شد اما Python در PATH پیدا نشد.'
      });
    }
    return { ok: true, action, logs, state: sanitizePublicState(st) };
  }

  if (action === 'install') {
    const logs = [];
    const saved = store.set(nextSettings);
    logs.push({ level: 'ok', text: `تنظیمات فارسی‌ساز در ${store.filePath} ذخیره شد.` });

    const configureWinShortcuts = body?.configureShortcuts !== false && !skipProbes;
    const res = installPlugin({ sourceDir, home, platform, env, configureWinShortcuts });
    logs.push({ level: 'ok', text: `پلاگین بومی ${res.pluginId} v${res.version} در ${res.installDir} نصب شد.` });

    if (configureWinShortcuts && platform === 'win32') {
      logs.push({
        level: 'info',
        text: `شورتکات‌ها: ${res.shortcuts.updated || 0} اصلاح‌شده، ${res.shortcuts.alreadyOk || 0} سالم، ${res.shortcuts.skippedPowertools || 0} Powertools.`
      });
    }

    if (!skipProbes) {
      const pushRes = await pushSettingsOnce({ pluginDir: res.installDir, prefs: saved, version: res.version, platform, env, home });
      if (pushRes.pushed > 0) {
        logs.push({ level: 'ok', text: `تنظیمات به‌صورت زنده روی ${pushRes.pushed} پنجره Antigravity اعمال شد.` });
      } else {
        logs.push({
          level: 'info',
          text: 'Antigravity در حال حاضر با پورت دیباگ متصل نیست؛ با اجرای برنامه یا ری‌استارت دیباگ فعال می‌شود.'
        });
      }
    }

    if (res.legacyAsarPatched) {
      logs.push({ level: 'warn', text: 'پچ قدیمی app.asar هنوز وجود دارد؛ برای پاکسازی از دکمه ری‌استارت و پاکسازی استفاده کنید.' });
    }

    if (body?.includeIde) {
      const ide = detectAntigravityIde({ platform, env, home });
      if (ide.installed && ide.pythonAvailable) {
        const ideRes = runIdeCommand(sourceDir, ['patch', '--target', 'ide', '--force', '--no-shortcuts']);
        logs.push({
          level: ideRes.ok ? 'ok' : 'warn',
          text: ideRes.ok ? 'استایل فارسی Antigravity IDE نیز به‌روزرسانی شد.' : `خطا در پچ IDE: ${ideRes.output}`
        });
      }
    }

    const st = await collect();
    return { ok: true, action, logs, state: sanitizePublicState(st) };
  }

  if (action === 'sync') {
    const saved = store.set(nextSettings);
    const logs = [{ level: 'ok', text: 'تنظیمات جدید ذخیره شد.' }];
    if (!skipProbes) {
      const targetDir = existsSync(pluginInstallDir(home)) ? pluginInstallDir(home) : sourceDir;
      const pushRes = await pushSettingsOnce({ pluginDir: targetDir, prefs: saved, platform, env, home });
      if (pushRes.pushed > 0) {
        logs.push({ level: 'ok', text: `همگام‌سازی زنده روی ${pushRes.pushed} پنجره Antigravity انجام شد.` });
      } else {
        logs.push({ level: 'warn', text: 'تنظیمات ذخیره شد، اما پنجره متصل با پورت دیباگ برای اعمال زنده پیدا نشد.' });
      }
    }
    const st = await collect();
    return { ok: true, action, logs, state: sanitizePublicState(st) };
  }

  if (action === 'heal-shortcuts') {
    const logs = [];
    if (platform !== 'win32') {
      logs.push({ level: 'info', text: 'ترمیم شورتکات‌های ویندوز فقط در سیستم‌عامل Windows انجام می‌شود.' });
    } else {
      const res = configureShortcuts({ platform, env, home, execPath: '' });
      logs.push({
        level: res.error ? 'err' : 'ok',
        text: res.error
          ? `خطا در ترمیم شورتکات‌ها: ${res.error}`
          : `شورتکات‌ها بررسی شدند: ${res.updated} اصلاح‌شده، ${res.alreadyOk} سالم، ${res.skippedPowertools} Powertools.`
      });
    }
    const st = await collect();
    return { ok: true, action, logs, state: sanitizePublicState(st) };
  }

  if (action === 'relaunch') {
    const pluginDir = existsSync(pluginInstallDir(home)) ? pluginInstallDir(home) : sourceDir;
    const res = scheduleRelaunchWithDebugPort({
      pluginDir,
      dataDir,
      platform,
      env,
      home,
      execPath: ''
    });
    const st = await collect();
    if (!res.scheduled) {
      return {
        ok: false,
        action,
        logs: [{ level: 'err', text: `راه‌اندازی مجدد زمان‌بندی نشد (${res.reason || 'خطای نامشخص'}).` }],
        state: sanitizePublicState(st)
      };
    }
    return {
      ok: true,
      action,
      relaunch: res,
      logs: [{ level: 'info', text: 'درخواست راه‌اندازی مجدد با پورت دیباگ (و پاکسازی بکاپ قدیمی در صورت وجود) ثبت شد.' }],
      state: sanitizePublicState(st)
    };
  }

  if (action === 'launch') {
    const exe = resolveAntigravityExecutable({ platform, env, home, execPath: '' });
    if (!exe) {
      const st = await collect();
      return {
        ok: false,
        action,
        logs: [{ level: 'err', text: 'فایل Antigravity.exe روی سیستم پیدا نشد.' }],
        state: sanitizePublicState(st)
      };
    }
    if (!skipProbes) {
      const child = spawn(exe, [DEBUG_FLAG], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        env: buildCleanTargetEnv(env)
      });
      child.unref?.();
    }
    const st = await collect();
    return {
      ok: true,
      action,
      logs: [{ level: 'ok', text: `Antigravity با پورت دیباگ اجرا شد: ${exe}` }],
      state: sanitizePublicState(st)
    };
  }

  if (action === 'uninstall') {
    const un = uninstallPlugin({ home });
    const logs = [{
      level: un.removed ? 'ok' : 'info',
      text: un.removed
        ? `پوشه پلاگین بومی از ${un.installDir} حذف شد.`
        : 'پلاگین بومی از قبل نصب نبود.'
    }];
    if (body?.restoreIde) {
      const ide = detectAntigravityIde({ platform, env, home });
      if (ide.installed && ide.pythonAvailable) {
        const ideRes = runIdeCommand(sourceDir, ['restore', '--target', 'ide']);
        logs.push({
          level: ideRes.ok ? 'ok' : 'warn',
          text: ideRes.ok ? 'فایل‌های Antigravity IDE به حالت اصلی بازگردانده شدند.' : `خطا در بازگردانی IDE: ${ideRes.output}`
        });
      }
    }
    const st = await collect();
    return { ok: true, action, logs, state: sanitizePublicState(st) };
  }

  if (action === 'ide-patch' || action === 'ide-restore') {
    const ide = detectAntigravityIde({ platform, env, home });
    if (!ide.installed) {
      const st = await collect();
      return { ok: false, action, logs: [{ level: 'warn', text: 'Antigravity IDE روی سیستم شناسایی نشد.' }], state: sanitizePublicState(st) };
    }
    if (!ide.pythonAvailable) {
      const st = await collect();
      return { ok: false, action, logs: [{ level: 'err', text: 'برای تغییر Antigravity IDE، نصب بودن Python در PATH الزامی است.' }], state: sanitizePublicState(st) };
    }
    const args = action === 'ide-patch'
      ? ['patch', '--target', 'ide', '--force', '--no-shortcuts']
      : ['restore', '--target', 'ide'];
    const ideRes = runIdeCommand(sourceDir, args);
    const st = await collect();
    return {
      ok: ideRes.ok,
      action,
      logs: [{ level: ideRes.ok ? 'ok' : 'err', text: ideRes.output || (ideRes.ok ? 'عملیات IDE انجام شد.' : 'عملیات IDE ناموفق بود.') }],
      state: sanitizePublicState(st)
    };
  }

  const st = await collect();
  return {
    ok: false,
    action: action || 'unknown',
    logs: [{ level: 'err', text: `عملیات ناشناخته: ${action}` }],
    state: sanitizePublicState(st)
  };
}

export function createGuiServer(options = {}) {
  const sourceDir = options.sourceDir || DEFAULT_ROOT;
  const guiDir = options.guiDir || DEFAULT_GUI_DIR;
  const home = options.home || homedir();
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const skipSystemProbes = Boolean(options.skipSystemProbes);
  const allowShutdown = options.allowShutdown !== false;

  const sessionToken = randomBytes(24).toString('hex');
  let boundPort = 0;
  let cachedFontFiles = {};

  const loadState = async () => {
    const sys = await inspectAntigravitySystem({
      sourceDir,
      home,
      env,
      platform,
      skipProcessCheck: skipSystemProbes,
      skipFontScan: skipSystemProbes,
      skipCdpProbe: skipSystemProbes
    });
    if (sys.fontFiles) cachedFontFiles = sys.fontFiles;
    return sanitizePublicState(sys);
  };

  const getFontFile = (family, weight) => {
    if (!family || !cachedFontFiles[family]) return '';
    const map = cachedFontFiles[family];
    const w = Number(weight) || 400;
    const candidate = map[w] || map[400] || map.any || '';
    if (candidate && isAllowedFontPath(candidate, { env, home }) && existsSync(candidate)) {
      return candidate;
    }
    return '';
  };

  const server = createServer(async (req, res) => {
    try {
      if (!isValidHost(req.headers.host, boundPort)) {
        sendJson(res, 403, { ok: false, error: 'Forbidden host' });
        return;
      }
      if (!isSameOriginRequest(req, boundPort)) {
        sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
        return;
      }

      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = u.pathname;

      if (req.method === 'GET' && pathname === '/') {
        const htmlPath = join(guiDir, 'index.html');
        const html = readFileSync(htmlPath, 'utf8').replace(
          '<!--AGY_RTL_TOKEN_META-->',
          `<meta name="agy-rtl-token" content="${sessionToken}">`
        );
        res.writeHead(200, securityHeaders({
          'Content-Type': MIME_TYPES['.html'],
          'Cache-Control': 'no-store'
        }));
        res.end(html);
        return;
      }

      const staticMap = {
        '/app.css': 'app.css',
        '/app.js': 'app.js',
        '/favicon.svg': 'favicon.svg'
      };
      if (req.method === 'GET' && Object.prototype.hasOwnProperty.call(staticMap, pathname)) {
        const filePath = join(guiDir, staticMap[pathname]);
        const ext = extname(filePath);
        res.writeHead(200, securityHeaders({
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store'
        }));
        createReadStream(filePath).pipe(res);
        return;
      }

      if (pathname.startsWith('/api/') && !hasValidToken(req, sessionToken, u.searchParams.get('token') || '')) {
        sendJson(res, 403, { ok: false, error: 'Unauthorized session token' });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/font') {
        const fam = u.searchParams.get('family') || '';
        const weight = u.searchParams.get('weight') || '400';
        if (!Object.keys(cachedFontFiles).length && !skipSystemProbes) {
          await loadState();
        }
        const fontPath = getFontFile(fam, weight);
        if (!fontPath) {
          res.writeHead(404, securityHeaders());
          res.end('Font not found');
          return;
        }
        const fext = extname(fontPath).toLowerCase();
        res.writeHead(200, securityHeaders({
          'Content-Type': MIME_TYPES[fext] || 'application/octet-stream',
          'Cache-Control': 'public, max-age=300'
        }));
        createReadStream(fontPath).pipe(res);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        const st = await loadState();
        sendJson(res, 200, st);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/install-font') {
        const fBody = await readJsonBody(req);
        const fRes = await installFreeFont(fBody?.family, { platform });
        if (fRes.status === 200) {
          cachedFontFiles = {};
          fRes.payload.state = await loadState();
        }
        sendJson(res, fRes.status, fRes.payload);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/action') {
        const aBody = await readJsonBody(req);
        const aRes = await runGuiAction(aBody, { sourceDir, home, env, platform, skipSystemProbes });
        sendJson(res, aRes.ok ? 200 : 400, aRes);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/shutdown') {
        sendJson(res, 200, { ok: true });
        if (allowShutdown) {
          setTimeout(() => { server.close(); }, 150);
        }
        return;
      }

      res.writeHead(404, securityHeaders());
      res.end('Not found');
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message ? err.message : String(err) });
    }
  });

  return {
    server,
    token: sessionToken,
    start(port = 0) {
      return new Promise((resolveStart, rejectStart) => {
        server.once('error', rejectStart);
        server.listen(port == null ? 0 : port, '127.0.0.1', () => {
          const addr = server.address();
          boundPort = addr.port;
          resolveStart({
            host: '127.0.0.1',
            port: addr.port,
            url: `http://127.0.0.1:${addr.port}/`,
            token: sessionToken
          });
        });
      });
    },
    close() {
      return new Promise(resolveClose => server.close(() => resolveClose()));
    }
  };
}

// ===== DESKTOP WINDOW LAUNCHER =====
export function findBrowserExe({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return '';
  const candidates = [
    join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(env.ProgramFiles || 'C:\\Program Files', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
  ];
  return candidates.find(p => p && existsSync(p)) || '';
}

export function seedNativeProfile(profileDir) {
  const defDir = join(profileDir, 'Default');
  mkdirSync(defDir, { recursive: true });
  const prefs = {
    translate: { enabled: false },
    translate_blocked_languages: ['fa', 'en', 'ar'],
    browser: { has_seen_welcome_page: true, check_default_browser: false },
    edge: { sidebar: { enabled: false }, hub_apps_sidebar_enabled: false },
    autofill: { enabled: false, profile_enabled: false, credit_card_enabled: false },
    credentials_enable_service: false,
    profile: { password_manager_enabled: false, exit_type: 'Normal' },
    spellcheck: { use_spelling_service: false }
  };
  const prefsPath = join(defDir, 'Preferences');
  writeFileSync(prefsPath, JSON.stringify(prefs, null, 2), 'utf8');
  return prefsPath;
}

export function cleanupStaleGuiProfiles() {
  try {
    const tmp = tmpdir();
    for (const name of readdirSync(tmp)) {
      if (name.startsWith(TMP_PROFILE_PREFIX)) {
        try { rmSync(join(tmp, name), { recursive: true, force: true }); } catch {}
      }
    }
  } catch {}
}

export function detectScreenWorkArea() {
  const fallback = { x: 0, y: 0, width: 1366, height: 728 };
  if (process.platform !== 'win32') return fallback;
  try {
    const ps = 'Add-Type -AssemblyName System.Windows.Forms; $w=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; Write-Output "$($w.X),$($w.Y),$($w.Width),$($w.Height)"';
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2500
    }).trim();
    const parts = out.split(',').map(n => parseInt(n, 10));
    if (parts.length === 4 && parts.every(n => !Number.isNaN(n)) && parts[2] >= 320 && parts[3] >= 320) {
      return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
    }
  } catch {}
  return fallback;
}

export function computeWindowGeometry(workArea) {
  const wa = workArea || { x: 0, y: 0, width: 1366, height: 728 };
  const maxW = Math.max(360, wa.width - 24);
  const width = wa.width - 24 < 960
    ? maxW
    : Math.min(maxW, Math.max(960, Math.min(1280, Math.round(wa.width * 0.78))));

  const maxH = Math.max(540, wa.height - 24);
  const height = wa.height - 24 < 660
    ? Math.min(wa.height - 16, maxH)
    : Math.min(maxH, Math.max(660, Math.min(860, Math.round(wa.height * 0.88))));

  const x = (wa.x || 0) + Math.max(0, Math.round((wa.width - width) / 2));
  const y = (wa.y || 0) + Math.max(0, Math.round((wa.height - height) / 2));
  return { width, height, x, y };
}

export function buildBrowserLaunchArgs(url, profileDir, geometry) {
  const g = geometry || { width: 1180, height: 780 };
  const args = [
    `--app=${url}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-translate',
    '--disable-features=Translate,TranslateUI,msEdgeSidebarV2,msEdgeSidebar,msUndersideButton,msEdgeMiniMenu,msEdgeDiscover,AutofillServerCommunication,MediaRouter,OptimizationHints',
    '--disable-extensions',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-background-networking',
    '--disable-notifications',
    '--disable-infobars',
    '--no-pings',
    '--force-dark-mode',
    `--window-size=${g.width},${g.height}`
  ];
  if (typeof g.x === 'number' && typeof g.y === 'number') {
    args.push(`--window-position=${g.x},${g.y}`);
  }
  return args;
}

export function openDesktopWindow(url, onClosed) {
  const exe = findBrowserExe();
  if (!exe) {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
    return null;
  }
  cleanupStaleGuiProfiles();
  const profileDir = mkdtempSync(join(tmpdir(), TMP_PROFILE_PREFIX));
  seedNativeProfile(profileDir);
  const geometry = computeWindowGeometry(detectScreenWorkArea());
  const child = spawn(exe, buildBrowserLaunchArgs(url, profileDir, geometry), {
    detached: false,
    stdio: 'ignore',
    windowsHide: false
  });
  child.once('exit', () => {
    try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
    if (typeof onClosed === 'function') onClosed();
  });
  return child;
}
