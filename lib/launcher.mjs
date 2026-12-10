import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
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

const WIN_APP_EXE_RE = /^antigravity\.exe$/i;

/** True when a path's basename is exactly `Antigravity.exe` (not "Antigravity IDE.exe" / "antigravity-tools.exe"). */
export function isAntigravityAppExe(p = '') {
  return WIN_APP_EXE_RE.test(win32.basename(String(p || '')));
}

export function resolveAntigravityExecutable({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  execPath = process.execPath
} = {}) {
  if (platform === 'win32') {
    // Inside the sidecar, Node runs as the very Antigravity.exe that is currently
    // installed, so this survives install-location changes made by updates.
    if (execPath && isAntigravityAppExe(execPath) && existsSync(execPath)) return execPath;
    const localAppData = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local');
    const candidates = [
      win32.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'),
      win32.join(env.ProgramW6432 || env.ProgramFiles || 'C:\\Program Files', 'Antigravity', 'Antigravity.exe'),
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

export function manualLaunchCommand({ platform = process.platform, env = process.env, home = homedir(), execPath = process.execPath } = {}) {
  const exe = resolveAntigravityExecutable({ platform, env, home, execPath });
  if (!exe) return `Antigravity ${DEBUG_FLAG}`;
  return `"${exe}" ${DEBUG_FLAG}`;
}

/**
 * Every folder Windows (or the Antigravity NSIS installer) may put an Antigravity
 * shortcut in. Known-folder paths (redirected Desktop, OneDrive, CommonPrograms…)
 * are additionally resolved inside the PowerShell script itself.
 */
export function shortcutScanDirs({ env = process.env, home = homedir() } = {}) {
  const appData = env.APPDATA || win32.join(home, 'AppData', 'Roaming');
  const quickLaunch = win32.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch');
  const dirs = [
    win32.join(home, 'Desktop'),
    env.OneDrive && win32.join(env.OneDrive, 'Desktop'),
    env.OneDriveConsumer && win32.join(env.OneDriveConsumer, 'Desktop'),
    env.OneDriveCommercial && win32.join(env.OneDriveCommercial, 'Desktop'),
    win32.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    win32.join(quickLaunch, 'User Pinned', 'TaskBar'),
    win32.join(quickLaunch, 'User Pinned', 'StartMenu'),
    quickLaunch,
    env.PUBLIC && win32.join(env.PUBLIC, 'Desktop'),
    env.ProgramData && win32.join(env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  ].filter(Boolean);
  const seen = new Set();
  return dirs.filter(d => {
    const key = d.replace(/[\\/]+$/, '').toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const psQuote = s => `'${String(s).replace(/'/g, "''")}'`;

/**
 * PowerShell that adds `--remote-debugging-port=0` to every shortcut whose target is
 * Antigravity.exe (Desktop, Start Menu, pinned taskbar…), repairs v1/v2 VBS launchers,
 * and never touches agy-powertools launchers. Each shortcut is handled independently so a
 * single locked/admin-only file cannot abort the rest. Prints one JSON line.
 */
export function buildShortcutHealScript({ exe = '', dirs = [], knownFolders = true } = {}) {
  return `
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$flag = '${DEBUG_FLAG}'
$exe = ${psQuote(exe)}
$cwd = ${psQuote(exe ? win32.dirname(exe) : '')}
$res = [ordered]@{ updated = 0; alreadyOk = 0; retargeted = 0; skippedPowertools = 0; removedLegacy = 0; failed = 0; scanned = 0; updatedPaths = @() }
$dirs = New-Object System.Collections.Generic.List[string]
foreach ($d in @(${dirs.map(psQuote).join(', ')})) { if ($d) { $dirs.Add($d) } }
foreach ($k in @(${knownFolders ? "'Desktop', 'Programs', 'CommonDesktopDirectory', 'CommonPrograms'" : ""})) {
  try { $p = [Environment]::GetFolderPath($k); if ($p) { $dirs.Add($p) } } catch {}
}
$seenDirs = @{}
$files = New-Object System.Collections.Generic.List[string]
foreach ($d in $dirs) {
  $key = $d.TrimEnd('\\').ToLowerInvariant()
  if ($seenDirs.ContainsKey($key)) { continue }
  $seenDirs[$key] = $true
  if (-not (Test-Path -LiteralPath $d)) { continue }
  try { Get-ChildItem -LiteralPath $d -Filter '*.lnk' -File -ErrorAction SilentlyContinue | ForEach-Object { $files.Add($_.FullName) } } catch {}
  try {
    Get-ChildItem -LiteralPath $d -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^antigravity' } | ForEach-Object {
      Get-ChildItem -LiteralPath $_.FullName -Filter '*.lnk' -File -ErrorAction SilentlyContinue | ForEach-Object { $files.Add($_.FullName) }
    }
  } catch {}
}
$sh = New-Object -ComObject WScript.Shell
$seenFiles = @{}
foreach ($f in $files) {
  $fk = $f.ToLowerInvariant()
  if ($seenFiles.ContainsKey($fk)) { continue }
  $seenFiles[$fk] = $true
  try {
    $s = $sh.CreateShortcut($f)
    $t = [string]$s.TargetPath
    $a = [string]$s.Arguments
    if ("$t $a" -match 'agy-powertools') { $res.skippedPowertools++; continue }
    if ("$t $a" -match 'launch-desktop\\.vbs') {
      if ([IO.Path]::GetFileName($f) -ieq 'Antigravity RTL.lnk') { Remove-Item -LiteralPath $f -Force; $res.removedLegacy++; continue }
      if (-not $exe) { continue }
      $s.TargetPath = $exe; $s.Arguments = $flag; $s.WorkingDirectory = $cwd; $s.IconLocation = "$exe,0"
      $s.Save(); $res.updated++; $res.updatedPaths += $f
      continue
    }
    if ([IO.Path]::GetFileName($t) -ine 'Antigravity.exe') { continue }
    $res.scanned++
    $changed = $false
    if ($exe -and $t -and -not (Test-Path -LiteralPath $t)) {
      $s.TargetPath = $exe; $s.WorkingDirectory = $cwd; $s.IconLocation = "$exe,0"
      $res.retargeted++; $changed = $true
    }
    if ($a -notmatch '--remote-debugging-port') {
      $s.Arguments = ($a.Trim() + ' ' + $flag).Trim()
      $changed = $true
    } elseif (-not $changed) {
      $res.alreadyOk++
    }
    if ($changed) { $s.Save(); $res.updated++; $res.updatedPaths += $f }
  } catch { $res.failed++ }
}
Write-Output ($res | ConvertTo-Json -Compress)
`.trim();
}

const encodePs = script => Buffer.from(script, 'utf16le').toString('base64');
const EMPTY_HEAL = Object.freeze({ updated: 0, alreadyOk: 0, retargeted: 0, skippedPowertools: 0, removedLegacy: 0, failed: 0, scanned: 0, updatedPaths: [] });

function parseHealOutput(stdout, stderr, status) {
  const line = String(stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
  if (status === 0 && line.startsWith('{')) {
    try {
      const parsed = JSON.parse(line);
      if (!Array.isArray(parsed.updatedPaths)) parsed.updatedPaths = parsed.updatedPaths ? [parsed.updatedPaths] : [];
      return { ...EMPTY_HEAL, ...parsed };
    } catch {}
  }
  return { ...EMPTY_HEAL, error: String(stderr || '').trim().slice(0, 300) || 'powershell failed' };
}

function healInputs({ platform, env, home, execPath }) {
  if (platform !== 'win32') return null;
  const exe = resolveAntigravityExecutable({ platform, env, home, execPath });
  return { exe, script: buildShortcutHealScript({ exe, dirs: shortcutScanDirs({ env, home }) }) };
}

const psArgs = script => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePs(script)];

/** Synchronous shortcut healing (used by the installer, which may block). */
export function configureShortcuts({ platform = process.platform, env = process.env, home = homedir(), execPath = process.execPath, timeoutMs = 25000 } = {}) {
  const inputs = healInputs({ platform, env, home, execPath });
  if (!inputs) return { ...EMPTY_HEAL };
  try {
    const res = spawnSync('powershell.exe', psArgs(inputs.script), { encoding: 'utf8', windowsHide: true, timeout: timeoutMs });
    return parseHealOutput(res.stdout, res.stderr || res.error?.message, res.status);
  } catch (err) {
    return { ...EMPTY_HEAL, error: err.message };
  }
}

/** Non-blocking shortcut healing for the sidecar, so CDP polling never stalls. */
export function configureShortcutsAsync({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  execPath = process.execPath,
  timeoutMs = 25000,
  spawnProcess = spawn
} = {}) {
  const inputs = healInputs({ platform, env, home, execPath });
  if (!inputs) return Promise.resolve({ ...EMPTY_HEAL });
  return new Promise(resolveHeal => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = value => { if (!settled) { settled = true; clearTimeout(timer); resolveHeal(value); } };
    let child;
    try {
      child = spawnProcess('powershell.exe', psArgs(inputs.script), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      finish({ ...EMPTY_HEAL, error: err.message });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ...EMPTY_HEAL, error: 'timeout' });
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.setEncoding?.('utf8');
    child.stderr?.setEncoding?.('utf8');
    child.stdout?.on('data', d => { stdout += d; });
    child.stderr?.on('data', d => { stderr += d; });
    child.on('error', err => finish({ ...EMPTY_HEAL, error: err.message }));
    child.on('close', code => finish(parseHealOutput(stdout, stderr, code)));
  });
}

export function powertoolsPaths(home = homedir()) {
  return {
    pluginDir: join(home, '.gemini', 'config', 'plugins', 'agy-powertools'),
    dataDir: join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools'),
    configFile: join(home, '.gemini', 'config', 'config.json')
  };
}

/** agy-powertools runs its own post-update relaunch prompt; when it is active we must not race it. */
export function powertoolsState({ home = homedir() } = {}) {
  const { pluginDir, configFile } = powertoolsPaths(home);
  let installed = false;
  let enabled = false;
  try {
    const manifest = JSON.parse(readFileSync(join(pluginDir, 'plugin.json'), 'utf8'));
    installed = true;
    enabled = manifest?.disabled !== true;
  } catch {}
  if (installed && enabled) {
    try {
      const cfg = JSON.parse(readFileSync(configFile, 'utf8'));
      if (cfg?.plugins?.['agy-powertools']?.enabled === false) enabled = false;
    } catch {}
  }
  return { installed, enabled };
}

const TERMINAL_STAGES = new Set(['done', 'failed']);

/** Detects a relaunch already in progress (ours or agy-powertools'), so two workers never kill each other's launch. */
export function relaunchInFlight({ dataDir, home = homedir(), now = Date.now(), windowMs = 90_000 } = {}) {
  const own = readRelaunchStatus(dataDir, { maxAgeMs: windowMs, now });
  if (own && !TERMINAL_STAGES.has(own.stage)) return { inFlight: true, by: 'self', stage: own.stage };
  const { dataDir: ptData } = powertoolsPaths(home);
  try {
    const st = JSON.parse(readFileSync(join(ptData, 'relaunch-state.json'), 'utf8'));
    if (Number(st?.lastRelaunchAt) > 0 && now - Number(st.lastRelaunchAt) < windowMs) {
      return { inFlight: true, by: 'agy-powertools', stage: 'recent-relaunch' };
    }
  } catch {}
  try {
    for (const name of readdirSync(join(ptData, 'jobs'))) {
      const mtime = statSync(join(ptData, 'jobs', name)).mtimeMs;
      if (now - mtime < windowMs) return { inFlight: true, by: 'agy-powertools', stage: 'job-pending' };
    }
  } catch {}
  return { inFlight: false };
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
  skipShortcuts = false,
  respectInFlight = true,
  now = Date.now()
} = {}) {
  const exe = resolveAntigravityExecutable({ platform, env, home, execPath });
  if (!exe) return { scheduled: false, reason: 'executable-not-found' };

  if (!skipShortcuts) {
    configureShortcuts({ platform, env, home, execPath });
  }

  if (platform !== 'win32') {
    return { scheduled: false, reason: 'unsupported-platform' };
  }

  const standardDataDir = win32.join(home, '.gemini', 'antigravity', 'plugin_data', 'antigravity-persian-rtl');
  const resolvedDataDir = dataDir || standardDataDir;

  // Never start a second worker while ours or agy-powertools' is mid-relaunch:
  // both kill every Antigravity.exe, so overlapping jobs would kill the fresh launch.
  if (respectInFlight) {
    const busy = relaunchInFlight({ dataDir: resolvedDataDir, home, now });
    if (busy.inFlight) return { scheduled: false, reason: 'relaunch-in-progress', by: busy.by };
  }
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
    installDir: dirname(exe),
    portFile: devToolsPortFile({ platform, env, home }),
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
