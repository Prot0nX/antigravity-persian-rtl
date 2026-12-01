import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEBUG_FLAG = '--remote-debugging-port=0';
const HAS_DEBUG_RE = /(?:^|\s)--remote-debugging-port(?:=\S+|\s+\d+|\b)/;

export function hasDebugArg(args = '') {
  return HAS_DEBUG_RE.test(String(args || ''));
}

export function injectDebugArg(args = '') {
  const trimmed = String(args || '').trim();
  if (HAS_DEBUG_RE.test(trimmed)) return trimmed;
  return trimmed ? `${trimmed} ${DEBUG_FLAG}` : DEBUG_FLAG;
}

export function isPowertoolsManagedShortcut(targetPath = '', args = '') {
  return /agy-powertools/i.test(`${targetPath || ''} ${args || ''}`);
}

export function isLegacyRtlVbsShortcut(targetPath = '', args = '') {
  return /launch-desktop\.vbs/i.test(`${targetPath || ''} ${args || ''}`);
}

export function antigravityUserDataDir({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (env.ANTIGRAVITY_USER_DATA_DIR) return env.ANTIGRAVITY_USER_DATA_DIR;
  if (platform === 'win32') return win32.join(env.APPDATA || win32.join(home, 'AppData', 'Roaming'), 'Antigravity');
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', 'Antigravity');
  return posix.join(env.XDG_CONFIG_HOME || posix.join(home, '.config'), 'Antigravity');
}

export function devToolsPortFile({ platform = process.platform, env = process.env, home = homedir(), portFile } = {}) {
  if (portFile) return portFile;
  if (env.ANTIGRAVITY_CDP_PORT_FILE) return env.ANTIGRAVITY_CDP_PORT_FILE;
  if (env.AGY_BROWSER_ACTIVE_PORT_FILE) return env.AGY_BROWSER_ACTIVE_PORT_FILE;
  const pathApi = platform === 'win32' ? win32 : posix;
  return pathApi.join(antigravityUserDataDir({ platform, env, home }), 'DevToolsActivePort');
}

export function resolveAntigravityExecutable({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
    const candidates = [
      win32.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'),
      win32.join(env.ProgramFiles || 'C:\\Program Files', 'Antigravity', 'Antigravity.exe')
    ];
    return candidates.find(p => existsSync(p)) || '';
  }
  if (platform === 'darwin') {
    const candidates = [
      '/Applications/Antigravity.app/Contents/MacOS/Electron',
      posix.join(home, 'Applications', 'Antigravity.app', 'Contents', 'MacOS', 'Electron')
    ];
    return candidates.find(p => existsSync(p)) || '';
  }
  const candidates = ['/usr/bin/antigravity', '/usr/local/bin/antigravity', '/opt/Antigravity/antigravity'];
  return candidates.find(p => existsSync(p)) || '';
}

export function manualLaunchCommand({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  const exe = resolveAntigravityExecutable({ platform, env, home });
  if (!exe) return `Antigravity ${DEBUG_FLAG}`;
  return `"${exe}" ${DEBUG_FLAG}`;
}

export function resolveWindowsShortcutDirs({ env = process.env, home = homedir() } = {}) {
  const fallbackDesktop = win32.join(home, 'Desktop');
  const fallbackPrograms = win32.join(env.APPDATA || win32.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  if (process.platform !== 'win32') return { desktop: fallbackDesktop, programs: fallbackPrograms };
  try {
    const res = spawnSync(
      'powershell',
      ['-NoProfile', '-Command', "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Environment]::GetFolderPath('Desktop'); [Environment]::GetFolderPath('Programs')"],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 }
    );
    const lines = String(res.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (lines.length >= 2) return { desktop: lines[0], programs: lines[1] };
  } catch {}
  return { desktop: fallbackDesktop, programs: fallbackPrograms };
}

export function configureShortcuts({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform !== 'win32') return { updated: 0, skippedPowertools: 0, removedLegacy: 0 };
  const exe = resolveAntigravityExecutable({ platform, env, home });
  if (!exe) return { updated: 0, skippedPowertools: 0, removedLegacy: 0, error: 'Antigravity.exe not found' };

  const { desktop, programs } = resolveWindowsShortcutDirs({ env, home });
  const exeEsc = exe.replace(/'/g, "''");
  const cwdEsc = dirname(exe).replace(/'/g, "''");
  const targets = [
    win32.join(desktop, 'Antigravity.lnk'),
    win32.join(programs, 'Antigravity.lnk'),
    win32.join(programs, 'Antigravity', 'Antigravity.lnk')
  ];
  const legacyVbsShortcuts = [
    win32.join(desktop, 'Antigravity RTL.lnk'),
    win32.join(programs, 'Antigravity RTL.lnk')
  ];

  const psScript = `
$ErrorActionPreference = 'Stop'
$sh = New-Object -ComObject WScript.Shell
$exe = '${exeEsc}'
$cwd = '${cwdEsc}'
$updated = 0; $skipped = 0; $removed = 0
$targets = @(${targets.map(p => `'${p.replace(/'/g, "''")}'`).join(', ')})
foreach ($lnk in $targets) {
  if (-not (Test-Path $lnk)) { continue }
  $s = $sh.CreateShortcut($lnk)
  $t = [string]$s.TargetPath
  $a = [string]$s.Arguments
  if ("$t $a" -match 'agy-powertools') { $skipped++; continue }
  if ("$t $a" -match 'launch-desktop\\.vbs') {
    $s.TargetPath = $exe
    $s.Arguments = '${DEBUG_FLAG}'
    $s.WorkingDirectory = $cwd
    $s.IconLocation = "$exe,0"
    $s.Save()
    $updated++
    continue
  }
  if ($t -ieq $exe -and $a -notmatch '--remote-debugging-port') {
    $s.Arguments = ($a.Trim() + ' ${DEBUG_FLAG}').Trim()
    $s.Save()
    $updated++
  }
}
$legacy = @(${legacyVbsShortcuts.map(p => `'${p.replace(/'/g, "''")}'`).join(', ')})
foreach ($lnk in $legacy) {
  if (-not (Test-Path $lnk)) { continue }
  $s = $sh.CreateShortcut($lnk)
  if ("$($s.TargetPath) $($s.Arguments)" -match 'launch-desktop\\.vbs') {
    Remove-Item -LiteralPath $lnk -Force
    $removed++
  }
}
Write-Output (@{ updated = $updated; skippedPowertools = $skipped; removedLegacy = $removed } | ConvertTo-Json -Compress)
`.trim();

  try {
    const res = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000
    });
    if (res.status === 0 && res.stdout.trim()) {
      return JSON.parse(res.stdout.trim());
    }
    return { updated: 0, skippedPowertools: 0, removedLegacy: 0, error: res.stderr || 'powershell failed' };
  } catch (err) {
    return { updated: 0, skippedPowertools: 0, removedLegacy: 0, error: err.message };
  }
}

export function buildCleanTargetEnv(baseEnv = process.env) {
  const env = { ...(baseEnv || {}) };
  for (const key of Object.keys(env)) {
    const up = key.toUpperCase();
    if (
      up === 'ELECTRON_RUN_AS_NODE' ||
      up === 'AGY_RTL_FROM_CMD' ||
      up === 'NODE_OPTIONS' ||
      up === 'NODE_USE_ENV_PROXY' ||
      up === 'ANTIGRAVITY_LS_ADDRESS' ||
      up === 'ANTIGRAVITY_CSRF_TOKEN' ||
      up.startsWith('ANTIGRAVITY_SIDECAR_') ||
      up.startsWith('AGY_PERSIAN_RTL_')
    ) {
      delete env[key];
    }
  }
  return env;
}

export function hasLegacyAsarBackup({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform !== 'win32') return false;
  const local = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
  return existsSync(win32.join(local, 'Programs', 'antigravity', 'resources', 'app.asar.orig.bak'));
}

function writeAtomicJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data) + '\n', 'utf8');
    renameSync(tmp, filePath);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

function sameDir(a, b) {
  let ra = resolve(a);
  let rb = resolve(b);
  try { ra = realpathSync.native(ra); } catch {}
  try { rb = realpathSync.native(rb); } catch {}
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

export function readRelaunchStatus(dataDir, { maxAgeMs = 120_000, now = Date.now() } = {}) {
  if (!dataDir) return null;
  const statusPath = join(dataDir, 'relaunch-status.json');
  if (!existsSync(statusPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(statusPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.at !== 'number') return null;
    if (now - parsed.at > maxAgeMs) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function scheduleRelaunchWithDebugPort({
  pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  dataDir,
  platform = process.platform,
  env = process.env,
  home = homedir(),
  spawnProcess = spawn,
  execPath = process.execPath,
  skipShortcuts = false
} = {}) {
  const exe = resolveAntigravityExecutable({ platform, env, home });
  if (!exe) return { scheduled: false, reason: 'executable-not-found' };

  if (!skipShortcuts) {
    configureShortcuts({ platform, env, home });
  }

  if (platform !== 'win32') {
    return { scheduled: false, reason: 'unsupported-platform' };
  }

  const standardDataDir = win32.join(home, '.gemini', 'antigravity', 'plugin_data', 'antigravity-persian-rtl');
  const resolvedDataDir = dataDir || standardDataDir;
  const nonce = randomUUID();
  const jobPath = join(resolvedDataDir, 'relaunch-job.json');
  const statusPath = join(resolvedDataDir, 'relaunch-status.json');
  const logPath = join(resolvedDataDir, 'relaunch.log');
  const asarPath = win32.join(dirname(exe), 'resources', 'app.asar');
  const asarBackupPath = win32.join(dirname(exe), 'resources', 'app.asar.orig.bak');

  writeAtomicJson(jobPath, {
    nonce,
    exe,
    args: [DEBUG_FLAG],
    asarPath,
    asarBackupPath,
    statusPath,
    logPath,
    requestedAt: Date.now()
  });

  writeAtomicJson(statusPath, {
    nonce,
    stage: 'scheduled',
    ok: null,
    restoredAsar: false,
    pid: null,
    at: Date.now()
  });

  const cmdPath = join(pluginDir, 'scripts', 'relaunch-antigravity.cmd');
  const workerPath = join(pluginDir, 'scripts', 'relaunch-worker.mjs');
  const isStandardDataDir = sameDir(resolvedDataDir, standardDataDir);
  const safeCmdPath = typeof cmdPath === 'string' && !/[%"\x00-\x1f\x7f]/.test(cmdPath);

  const attempts = [];
  if (isStandardDataDir && safeCmdPath && existsSync(cmdPath)) {
    const explorerExe = env.SystemRoot ? win32.join(env.SystemRoot, 'explorer.exe') : 'explorer.exe';
    attempts.push(['explorer-cmd', explorerExe, [cmdPath], buildCleanTargetEnv(env)]);
  }
  if (existsSync(workerPath)) {
    attempts.push(['node-worker', execPath, [workerPath, jobPath], { ...buildCleanTargetEnv(env), ELECTRON_RUN_AS_NODE: '1' }]);
  }

  for (const [launchMethod, cmd, args, childEnv] of attempts) {
    try {
      const child = spawnProcess(cmd, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: childEnv
      });
      child?.on?.('error', () => {});
      child?.unref?.();
      return { scheduled: true, nonce, launchMethod, exe, jobPath, statusPath };
    } catch {}
  }

  try {
    writeAtomicJson(statusPath, {
      nonce,
      stage: 'failed',
      ok: false,
      restoredAsar: false,
      error: 'worker-launch-failed',
      pid: null,
      at: Date.now()
    });
  } catch {}
  return { scheduled: false, reason: 'worker-launch-failed', nonce };
}
