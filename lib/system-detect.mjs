// ===== DEPENDENCIES / IMPORTS =====
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep, win32 } from 'node:path';
import { probeCdpState } from './cdp-host.mjs';
import { readGuardianState } from './guardian.mjs';
import {
  antigravityUserDataDir,
  hasLegacyAsarBackup,
  manualLaunchCommand,
  powertoolsState,
  readRelaunchStatus,
  resolveAntigravityExecutable
} from './launcher.mjs';
import { pluginInstallDir } from './lifecycle.mjs';
import { createSettingsStore, dataDirPath } from './settings.mjs';

// ===== CONFIGURATION =====
export const FREE_FONT_CATALOG = Object.freeze({
  Vazirmatn: { repo: 'rastikerdar/vazirmatn', labelFa: 'وزیرمتن · پیشنهادی' },
  Estedad: { repo: 'aminabedi68/Estedad', labelFa: 'استعداد' },
  Shabnam: { repo: 'rastikerdar/shabnam-font', labelFa: 'شبنم' },
  Sahel: { repo: 'rastikerdar/sahel-font', labelFa: 'ساحل' },
  Mikhak: { repo: 'aminabedi68/Mikhak', labelFa: 'میخک' },
  Samim: { repo: 'rastikerdar/samim-font', labelFa: 'صمیم' },
  Parastoo: { repo: 'rastikerdar/parastoo-font', labelFa: 'پرستو' },
  Tanha: { repo: 'rastikerdar/tanha-font', labelFa: 'تنها' }
});

export const DEFAULT_FONT_CHOICES = Object.freeze([
  'Vazirmatn',
  'Estedad',
  'Shabnam',
  'Sahel',
  'Mikhak',
  'Samim',
  'Parastoo',
  'Tanha',
  'Vazir',
  'IRANSansX',
  'IRANSans',
  'Yekan Bakh',
  'Tahoma',
  'Segoe UI'
]);

const FONT_EXT_RE = /\.(ttf|otf)$/i;
const IDE_MARKER = 'AGY_PERSIAN_RTL_V1';

// ===== HELPERS =====
function readJsonSafe(filePath, fallback = null) {
  try {
    if (!filePath || !existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function resolveWindowsFontDirs({ env = process.env, home = homedir() } = {}) {
  const localAppData = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
  const winDir = env.WINDIR || 'C:\\Windows';
  return {
    localFonts: win32.join(localAppData, 'Microsoft', 'Windows', 'Fonts'),
    sysFonts: win32.join(winDir, 'Fonts')
  };
}

function isWithinDir(targetPath, baseDir) {
  if (!baseDir) return false;
  const resolvedBase = resolve(baseDir);
  const resolvedTarget = resolve(targetPath);
  const baseLower = resolvedBase.toLowerCase();
  const targetLower = resolvedTarget.toLowerCase();
  const withSep = baseLower.endsWith(sep) ? baseLower : baseLower + sep;
  return targetLower.startsWith(withSep);
}

// ===== CORE LOGIC =====
/**
 * Ensures served font paths stay strictly inside Windows local or system font directories.
 */
export function isAllowedFontPath(filePath, { env = process.env, home = homedir() } = {}) {
  if (!filePath || typeof filePath !== 'string') return false;
  if (filePath.includes('\0') || !FONT_EXT_RE.test(filePath)) return false;
  const resolved = resolve(filePath);
  const { localFonts, sysFonts } = resolveWindowsFontDirs({ env, home });
  return isWithinDir(resolved, localFonts) || isWithinDir(resolved, sysFonts);
}

export function scanInstalledFonts({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  const fontFiles = {};
  const installedSet = new Set();
  if (platform !== 'win32') {
    return { fonts: [], fontFiles };
  }

  const { localFonts, sysFonts } = resolveWindowsFontDirs({ env, home });
  const knownFamilies = DEFAULT_FONT_CHOICES;

  const psScript = [
    '$ErrorActionPreference="SilentlyContinue"',
    '$rows=@()',
    'foreach($k in @("HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts","HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts")){',
    '  if(Test-Path $k){',
    '    $p=Get-ItemProperty $k',
    '    foreach($prop in $p.PSObject.Properties){',
    '      if($prop.Name -notmatch "^PS" -and $prop.Value -is [string]){',
    '        $rows += ($prop.Name + "|" + $prop.Value)',
    '      }',
    '    }',
    '  }',
    '}',
    '$rows -join "`n"'
  ].join('; ');

  try {
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 7000
    });

    for (const line of String(raw || '').split(/\r?\n/)) {
      const idx = line.indexOf('|');
      if (idx === -1) continue;
      const regName = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (!regName || !val) continue;

      let fullPath = val;
      if (!win32.isAbsolute(val)) {
        const localCand = win32.join(localFonts, val);
        const sysCand = win32.join(sysFonts, val);
        fullPath = existsSync(localCand) ? localCand : sysCand;
      }

      if (!FONT_EXT_RE.test(fullPath) || !existsSync(fullPath)) continue;
      if (!isAllowedFontPath(fullPath, { env, home })) continue;

      const cleanName = regName.replace(/\s*\((TrueType|OpenType|All Res)\)\s*$/i, '').trim();
      for (const fam of knownFamilies) {
        if (cleanName.toLowerCase().startsWith(fam.toLowerCase())) {
          installedSet.add(fam);
          if (!fontFiles[fam]) fontFiles[fam] = {};
          let weight = 400;
          if (/thin/i.test(cleanName)) weight = 100;
          else if (/extralight/i.test(cleanName)) weight = 200;
          else if (/light/i.test(cleanName)) weight = 300;
          else if (/medium/i.test(cleanName)) weight = 500;
          else if (/semibold/i.test(cleanName)) weight = 600;
          else if (/extrabold/i.test(cleanName)) weight = 800;
          else if (/black/i.test(cleanName)) weight = 900;
          else if (/bold/i.test(cleanName)) weight = 700;
          if (!fontFiles[fam][weight]) fontFiles[fam][weight] = fullPath;
          if (!fontFiles[fam].any) fontFiles[fam].any = fullPath;
        }
      }
    }
  } catch {
    // Font scan is best-effort; fallback choices still work via CSS / Google Fonts
  }

  const fonts = DEFAULT_FONT_CHOICES
    .filter(f => installedSet.has(f))
    .map(f => ({ family: f, installed: true }));

  return { fonts, fontFiles };
}

export function detectRunningAntigravity({ platform = process.platform } = {}) {
  if (platform !== 'win32') return false;
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4000
    });
    return /"Antigravity\.exe"/i.test(out || '');
  } catch {
    return false;
  }
}

export function detectPython({ platform = process.platform } = {}) {
  const cmd = platform === 'win32' ? 'where' : 'which';
  try {
    execFileSync(cmd, ['python'], { stdio: 'ignore', windowsHide: true, timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function findWorkbenchHtmlFiles(rootDir, out = []) {
  if (!existsSync(rootDir)) return out;
  try {
    for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
      const full = join(rootDir, entry.name);
      if (entry.isDirectory()) {
        findWorkbenchHtmlFiles(full, out);
      } else if (entry.isFile() && /^workbench.*\.html$/i.test(entry.name)) {
        out.push(full);
      }
    }
  } catch {}
  return out;
}

export function detectAntigravityIde({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform !== 'win32') {
    return { installed: false, dir: '', patched: false, pythonAvailable: false };
  }
  const localAppData = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
  const ideDir = win32.join(localAppData, 'Programs', 'Antigravity IDE');
  const appRoot = win32.join(ideDir, 'resources', 'app');
  if (!existsSync(appRoot)) {
    return { installed: false, dir: ideDir, patched: false, pythonAvailable: false };
  }

  let patched = false;
  const htmlFiles = findWorkbenchHtmlFiles(win32.join(appRoot, 'out', 'vs', 'code'));
  for (const f of htmlFiles) {
    try {
      const txt = readFileSync(f, 'utf8');
      if (txt.includes(IDE_MARKER) || existsSync(`${f}.orig.bak`)) {
        patched = true;
        break;
      }
    } catch {}
  }

  if (!patched) {
    const cssFile = win32.join(appRoot, 'out', 'jetskiMain.tailwind.css');
    try {
      if (existsSync(cssFile) && readFileSync(cssFile, 'utf8').includes(IDE_MARKER)) {
        patched = true;
      }
    } catch {}
  }

  return {
    installed: true,
    dir: ideDir,
    patched,
    pythonAvailable: detectPython({ platform })
  };
}

export function readInstalledPluginMeta(home = homedir()) {
  const installDir = pluginInstallDir(home);
  const manifestPath = join(installDir, 'plugin.json');
  const pkgPath = join(installDir, 'package.json');
  if (!existsSync(manifestPath)) {
    return { installed: false, installedVersion: '', installDir };
  }
  const manifest = readJsonSafe(manifestPath, {});
  const pkg = readJsonSafe(pkgPath, {});
  return {
    installed: true,
    installedVersion: String(manifest?.version || pkg?.version || ''),
    installDir
  };
}

export async function inspectAntigravitySystem({
  sourceDir,
  home = homedir(),
  env = process.env,
  platform = process.platform,
  skipProcessCheck = false,
  skipFontScan = false,
  skipCdpProbe = false
} = {}) {
  const repoPkg = readJsonSafe(sourceDir ? join(sourceDir, 'package.json') : '', {});
  const version = String(repoPkg?.version || '3.1.0');

  const exePath = resolveAntigravityExecutable({ platform, env, home, execPath: '' });
  const exeExists = Boolean(exePath && existsSync(exePath));
  const running = skipProcessCheck ? false : detectRunningAntigravity({ platform });
  const userDataDir = antigravityUserDataDir({ platform, env, home });
  const legacyAsarPatched = hasLegacyAsarBackup({ platform, env, home });
  const manualCommand = manualLaunchCommand({ platform, env, home, execPath: exePath || '' });

  const dataDir = dataDirPath(home);
  const pluginMeta = readInstalledPluginMeta(home);
  const upToDate = Boolean(pluginMeta.installed && pluginMeta.installedVersion === version);

  const cdp = skipCdpProbe
    ? { portFileExists: false, port: 0, status: 'skipped', reason: 'skipped', targetCount: 0, targets: [] }
    : await probeCdpState({ platform, env, home });

  const settings = createSettingsStore(dataDir).get();
  const guardianRaw = readGuardianState(dataDir);
  const powertools = powertoolsState({ home });
  const relaunchStatus = readRelaunchStatus(dataDir);
  const ide = detectAntigravityIde({ platform, env, home });
  const fontScan = skipFontScan ? { fonts: [], fontFiles: {} } : scanInstalledFonts({ platform, env, home });

  return {
    version,
    desktop: {
      exePath,
      exeExists,
      running,
      userDataDir,
      legacyAsarPatched,
      manualCommand
    },
    plugin: {
      installed: pluginMeta.installed,
      installedVersion: pluginMeta.installedVersion,
      installDir: pluginMeta.installDir,
      upToDate,
      dataDir
    },
    cdp: {
      portFileExists: cdp.portFileExists,
      port: cdp.port,
      status: cdp.status,
      reason: cdp.reason,
      targetCount: cdp.targetCount
    },
    guardian: {
      recoveryMode: settings.recovery,
      lastGoodAt: Number(guardianRaw?.lastGoodAt) || 0,
      lastUpdateRecoveredAt: Number(guardianRaw?.lastUpdateRecoveredAt) || 0,
      lastDecision: guardianRaw?.lastDecision || null
    },
    powertools,
    relaunchStatus,
    ide,
    fonts: fontScan.fonts,
    fontFiles: fontScan.fontFiles,
    freeCatalog: FREE_FONT_CATALOG,
    settings
  };
}
