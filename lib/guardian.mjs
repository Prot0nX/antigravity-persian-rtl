/**
 * Update-resilience layer ("guardian") for the Persian RTL sidecar.
 *
 * The plugin files live in ~/.gemini and survive every Antigravity update, but the
 * `--remote-debugging-port` switch that live CSS/JS injection needs does not:
 *   - electron-updater's quitAndInstall() relaunches the app with no arguments;
 *   - the NSIS installer may rewrite Desktop / Start Menu shortcuts without it;
 *   - without the switch, Antigravity deletes DevToolsActivePort on start.
 *
 * The sidecar itself is always started by Antigravity (restart_policy: always), so
 * it is the one component guaranteed to run after an update. The guardian:
 *   1. re-adds the switch to every Antigravity shortcut (async, never blocks CDP);
 *   2. remembers a fingerprint of the app build whenever CDP is confirmed working;
 *   3. when CDP is missing on a freshly started *updated* build, relaunches once
 *      automatically (attempts capped per build), otherwise asks once per session.
 * It never races agy-powertools, which runs its own post-update relaunch prompt.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  antigravityUserDataDir,
  configureShortcutsAsync,
  powertoolsState,
  relaunchInFlight,
  resolveAntigravityExecutable,
  scheduleRelaunchWithDebugPort
} from './launcher.mjs';

export const RECOVERY_MODES = Object.freeze(['auto', 'prompt', 'off']);

export const GUARDIAN_DEFAULTS = Object.freeze({
  maxAutoAttempts: 2,
  freshAppWindowMs: 3 * 60_000,
  promptCooldownMs: 30 * 60_000,
  confirmMissingPolls: 3,
  inFlightRetryMs: 45_000,
  proactiveHealDelayMs: 10_000,
  maxHandledSessions: 8
});

const STATE_FILE = 'guardian-state.json';

/** Identifies an installed Antigravity build: exe + app.asar size/mtime change with every update. */
export function appFingerprint(exe) {
  if (!exe) return '';
  const parts = [String(exe).toLowerCase()];
  for (const p of [exe, join(dirname(exe), 'resources', 'app.asar')]) {
    try {
      const st = statSync(p);
      parts.push(`${st.size}:${Math.round(st.mtimeMs)}`);
    } catch {
      parts.push('-');
    }
  }
  return parts.join('|');
}

export function readGuardianState(dataDir) {
  try {
    const parsed = JSON.parse(readFileSync(join(dataDir, STATE_FILE), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeGuardianState(dataDir, state) {
  const filePath = join(dataDir, STATE_FILE);
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    renameSync(tmp, filePath);
  } catch (err) {
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}

/**
 * Pure recovery policy. Returns { action: 'none' | 'auto-relaunch' | 'prompt', reason }.
 * Silent relaunch only happens for an updated build that started moments ago, so a
 * mid-session sidecar restart, a deep-link launch or an unfixable shortcut never
 * loses the user's work without asking.
 */
export function decideRecovery({
  platform = process.platform,
  mode = 'auto',
  rtlEnabled = true,
  sessionHandled = false,
  relaunchInFlight: inFlight = false,
  powertoolsActive = false,
  fingerprint = '',
  lastGoodFingerprint = '',
  autoAttempts = 0,
  appAgeMs = null,
  lastPromptAt = 0,
  now = Date.now(),
  maxAutoAttempts = GUARDIAN_DEFAULTS.maxAutoAttempts,
  freshAppWindowMs = GUARDIAN_DEFAULTS.freshAppWindowMs,
  promptCooldownMs = GUARDIAN_DEFAULTS.promptCooldownMs
} = {}) {
  if (platform !== 'win32') return { action: 'none', reason: 'unsupported-platform' };
  if (mode === 'off') return { action: 'none', reason: 'recovery-off' };
  if (!rtlEnabled) return { action: 'none', reason: 'rtl-disabled' };
  if (sessionHandled) return { action: 'none', reason: 'already-handled-session' };
  if (inFlight) return { action: 'none', reason: 'relaunch-in-flight' };
  if (powertoolsActive) return { action: 'none', reason: 'deferred-to-powertools' };

  const updated = Boolean(fingerprint && lastGoodFingerprint && fingerprint !== lastGoodFingerprint);
  let promptReason = updated ? 'post-update' : 'debug-port-missing';

  if (mode === 'auto' && updated) {
    const fresh = Number.isFinite(appAgeMs) && appAgeMs >= 0 && appAgeMs <= freshAppWindowMs;
    if (autoAttempts >= maxAutoAttempts) promptReason = 'auto-attempts-exhausted';
    else if (!fresh) promptReason = 'app-not-fresh';
    else return { action: 'auto-relaunch', reason: 'post-update' };
  }

  if (lastPromptAt && now - lastPromptAt < promptCooldownMs) return { action: 'none', reason: 'prompt-cooldown' };
  return { action: 'prompt', reason: promptReason };
}

const encodePs = script => Buffer.from(script, 'utf16le').toString('base64');

function runPowerShell(script, { spawnProcess = spawn, env = process.env, timeoutMs = 12000 } = {}) {
  return new Promise(resolveRun => {
    let out = '';
    let done = false;
    const finish = value => { if (!done) { done = true; clearTimeout(timer); resolveRun(value); } };
    let child;
    try {
      child = spawnProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePs(script)], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env
      });
    } catch {
      finish({ code: -1, out: '' });
      return;
    }
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish({ code: -1, out }); }, timeoutMs);
    timer.unref?.();
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', d => { out += d; });
    child.on('error', () => finish({ code: -1, out }));
    child.on('close', code => finish({ code, out }));
  });
}

/**
 * Start time of the Antigravity main process that owns this sidecar
 * (sidecar <- cmd.exe <- language_server.exe <- Antigravity.exe). Falls back to the
 * Chromium `lockfile` mtime in the user-data dir. Resolves { startedAt: number|null, source }.
 */
export async function findAppStartTime({
  pid = process.pid,
  platform = process.platform,
  env = process.env,
  home = homedir(),
  spawnProcess = spawn
} = {}) {
  if (platform === 'win32' && Number.isInteger(pid) && pid > 0) {
    const script = `
$ProgressPreference = 'SilentlyContinue'
$all = @{}
Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CreationDate -ErrorAction Stop | ForEach-Object { $all[[int]$_.ProcessId] = $_ }
$cur = $all[${pid}]
for ($i = 0; $i -lt 10 -and $cur; $i++) {
  $parent = $all[[int]$cur.ParentProcessId]
  if (-not $parent -or ($parent.CreationDate -and $cur.CreationDate -and $parent.CreationDate -gt $cur.CreationDate)) { break }
  if ($parent.Name -ieq 'Antigravity.exe') {
    Write-Output (@{ pid = [int]$parent.ProcessId; startedAt = ([DateTimeOffset]$parent.CreationDate).ToUnixTimeMilliseconds() } | ConvertTo-Json -Compress)
    exit 0
  }
  $cur = $parent
}
exit 3`.trim();
    const res = await runPowerShell(script, { spawnProcess, env });
    const line = String(res.out || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).pop() || '';
    if (res.code === 0 && line.startsWith('{')) {
      try {
        const parsed = JSON.parse(line);
        if (Number.isFinite(parsed.startedAt) && parsed.startedAt > 0) {
          return { startedAt: parsed.startedAt, source: 'process', pid: parsed.pid };
        }
      } catch {}
    }
  }
  try {
    const st = statSync(join(antigravityUserDataDir({ platform, env, home }), 'lockfile'));
    return { startedAt: st.mtimeMs, source: 'lockfile' };
  } catch {}
  return { startedAt: null, source: 'unknown' };
}

export const PROMPT_TITLE = 'فارسی‌ساز Antigravity';

export function promptText(reason) {
  const head = reason === 'post-update' || reason === 'auto-attempts-exhausted' || reason === 'app-not-fresh'
    ? 'Antigravity به‌روزرسانی شده و این بار بدون پورت دیباگ اجرا شده است؛ برای همین فارسی‌ساز فعلاً غیرفعال است.'
    : 'Antigravity بدون پورت دیباگ اجرا شده است؛ برای همین فارسی‌ساز فعلاً غیرفعال است.';
  return `${head}\n\nAntigravity یک‌بار ری‌استارت شود تا فارسی‌ساز دوباره فعال شود؟\n(گفتگوها حفظ می‌شوند. شورتکات‌ها هم اصلاح شده‌اند تا دفعه بعد نیازی به این کار نباشد.)`;
}

/** Native OK/Cancel box (RTL, system-modal). Resolves true when the user accepts. */
export function showRelaunchPrompt({ text, title = PROMPT_TITLE, env = process.env, platform = process.platform, spawnProcess = spawn } = {}) {
  if (platform !== 'win32') return Promise.resolve(false);
  // 1 OKCancel + 64 Information + 4096 SystemModal + 524288 Right + 1048576 RtlReading
  const script = `$ws = New-Object -ComObject WScript.Shell; $ans = $ws.Popup($env:AGY_RTL_PROMPT_TEXT, 0, $env:AGY_RTL_PROMPT_TITLE, 1 + 64 + 4096 + 524288 + 1048576); if ($ans -eq 1) { exit 10 } else { exit 0 }`;
  return runPowerShell(script, {
    spawnProcess,
    env: { ...env, AGY_RTL_PROMPT_TEXT: text, AGY_RTL_PROMPT_TITLE: title },
    timeoutMs: 30 * 60_000
  }).then(res => res.code === 10);
}

export function createRecoveryGuardian({
  dataDir,
  pluginDir,
  home = homedir(),
  env = process.env,
  platform = process.platform,
  execPath = process.execPath,
  getSettings = () => ({}),
  schedule = opts => scheduleRelaunchWithDebugPort(opts),
  heal = opts => configureShortcutsAsync(opts),
  prompt = showRelaunchPrompt,
  appStartTime = findAppStartTime,
  getPowertools = () => powertoolsState({ home }),
  getInFlight = () => relaunchInFlight({ dataDir, home }),
  now = () => Date.now(),
  log = () => {},
  options = {}
} = {}) {
  const opts = { ...GUARDIAN_DEFAULTS, ...options };
  const exe = () => resolveAntigravityExecutable({ platform, env, home, execPath });

  let healPromise = null;
  let lastHeal = null;
  let connected = false;
  let missingPolls = 0;
  let missingReason = '';
  let evaluating = false;
  let settled = false;
  let retryAfter = 0;
  let lastDecision = null;
  let healTimer = null;

  const safeWrite = state => {
    try { writeGuardianState(dataDir, state); } catch (err) { log(`guardian state write failed: ${err.message}`); }
  };

  const healOnce = () => {
    if (!healPromise) {
      healPromise = Promise.resolve()
        .then(() => heal({ platform, env, home, execPath }))
        .then(res => {
          lastHeal = { ...(res || {}), at: now() };
          if (res?.updated) log(`healed ${res.updated} Antigravity shortcut(s)`);
          return lastHeal;
        })
        .catch(err => {
          lastHeal = { error: err?.message || String(err), at: now() };
          return lastHeal;
        });
    }
    return healPromise;
  };

  const markSessionHandled = (state, action) => {
    const key = env.ANTIGRAVITY_LS_ADDRESS;
    if (!key) return;
    const list = Array.isArray(state.handledSessions) ? state.handledSessions.filter(s => s && s.key !== key) : [];
    list.push({ key, action, at: now() });
    state.handledSessions = list.slice(-opts.maxHandledSessions);
  };

  const relaunch = () => schedule({ dataDir, pluginDir, home, env, platform, execPath, skipShortcuts: true });

  const evaluate = async () => {
    evaluating = true;
    try {
      await healOnce();
      if (connected) return;

      const settings = getSettings() || {};
      const mode = RECOVERY_MODES.includes(settings.recovery) ? settings.recovery : 'auto';
      const state = readGuardianState(dataDir);
      const sessionKey = env.ANTIGRAVITY_LS_ADDRESS || '';
      const fingerprint = appFingerprint(exe());
      const autoAttempts = state.autoAttempts?.fingerprint === fingerprint ? Number(state.autoAttempts.count) || 0 : 0;
      const updated = Boolean(fingerprint && state.lastGoodFingerprint && fingerprint !== state.lastGoodFingerprint);
      const pt = getPowertools() || {};
      const inFlight = getInFlight() || {};

      let appAgeMs = null;
      let appAgeSource = 'skipped';
      if (mode === 'auto' && updated && !pt.enabled && !inFlight.inFlight) {
        const started = await appStartTime({ platform, env, home });
        appAgeSource = started?.source || 'unknown';
        if (Number.isFinite(started?.startedAt)) appAgeMs = now() - started.startedAt;
      }

      const decision = decideRecovery({
        platform,
        mode,
        rtlEnabled: settings.enabled !== false,
        sessionHandled: Boolean(sessionKey && state.handledSessions?.some?.(s => s?.key === sessionKey)),
        relaunchInFlight: Boolean(inFlight.inFlight),
        powertoolsActive: Boolean(pt.enabled),
        fingerprint,
        lastGoodFingerprint: state.lastGoodFingerprint || '',
        autoAttempts,
        appAgeMs,
        lastPromptAt: Number(state.lastPromptAt) || 0,
        now: now(),
        maxAutoAttempts: opts.maxAutoAttempts,
        freshAppWindowMs: opts.freshAppWindowMs,
        promptCooldownMs: opts.promptCooldownMs
      });

      lastDecision = { ...decision, mode, updated, appAgeMs, appAgeSource, missingReason, at: now() };
      log(`recovery decision: ${decision.action} (${decision.reason})`);

      if (decision.action === 'auto-relaunch') {
        markSessionHandled(state, 'auto-relaunch');
        state.autoAttempts = { fingerprint, count: autoAttempts + 1, lastAt: now() };
        state.lastDecision = lastDecision;
        safeWrite(state);
        const res = relaunch();
        lastDecision.result = res;
      } else if (decision.action === 'prompt') {
        markSessionHandled(state, 'prompt');
        state.lastPromptAt = now();
        state.lastDecision = lastDecision;
        safeWrite(state);
        void Promise.resolve(prompt({ text: promptText(decision.reason), env, platform }))
          .then(accepted => {
            if (!lastDecision) return;
            lastDecision.promptAccepted = Boolean(accepted);
            if (accepted && !connected) lastDecision.result = relaunch();
          })
          .catch(() => {});
      } else {
        state.lastDecision = lastDecision;
        safeWrite(state);
      }

      if (decision.reason === 'relaunch-in-flight') {
        retryAfter = now() + opts.inFlightRetryMs;
      } else {
        settled = true;
      }
    } catch (err) {
      log(`guardian evaluate failed: ${err?.message || err}`);
      settled = true;
    } finally {
      evaluating = false;
    }
  };

  return {
    /** Proactively re-adds the debug flag to shortcuts shortly after start (updates may have rewritten them). */
    start() {
      if (healTimer) return;
      healTimer = setTimeout(() => { void healOnce(); }, opts.proactiveHealDelayMs);
      healTimer.unref?.();
    },
    stop() {
      if (healTimer) clearTimeout(healTimer);
      healTimer = null;
    },
    healOnce,
    onDebugPortReady() {
      missingPolls = 0;
      missingReason = '';
      if (connected) return;
      connected = true;
      const fingerprint = appFingerprint(exe());
      if (!fingerprint) return;
      const state = readGuardianState(dataDir);
      if (state.lastGoodFingerprint && state.lastGoodFingerprint !== fingerprint) {
        state.lastUpdateRecoveredAt = now();
      }
      state.lastGoodFingerprint = fingerprint;
      state.lastGoodAt = now();
      delete state.autoAttempts;
      safeWrite(state);
    },
    onDebugPortMissing({ reason = 'debug-port-missing' } = {}) {
      if (connected) return;
      // Antigravity only forwards this variable when it was started with the debug switch,
      // so a missing port file is just "not written yet", never a reason to relaunch.
      if (env.AGY_BROWSER_ACTIVE_PORT_FILE) return;
      missingPolls++;
      missingReason = reason;
      if (missingPolls === 1) void healOnce();
      if (missingPolls < opts.confirmMissingPolls || evaluating || settled) return;
      if (retryAfter && now() < retryAfter) return;
      void evaluate();
    },
    /** Wait for any in-flight evaluation (used by tests). */
    async idle() {
      while (evaluating) await new Promise(r => setTimeout(r, 5));
      if (healPromise) await healPromise;
    },
    status() {
      const state = readGuardianState(dataDir);
      return {
        connected,
        missingReason,
        lastDecision,
        lastHeal,
        lastUpdateRecoveredAt: Number(state.lastUpdateRecoveredAt) || 0
      };
    }
  };
}
