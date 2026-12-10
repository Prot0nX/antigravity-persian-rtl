import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCleanTargetEnv } from '../lib/launcher.mjs';

const LANGUAGE_SERVER_IMAGE_RE = /^language_server[\w.-]*\.exe$/i;
const ANTIGRAVITY_IMAGE_RE = /^antigravity\.exe$/i;

function sleepMs(ms) {
  return new Promise(r => setTimeout(r, Math.max(0, ms)));
}

function formatClock(d = new Date()) {
  const pad = (n, l = 2) => String(n).padStart(l, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function atomicWriteJson(filePath, data) {
  if (!filePath) return;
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

function appendLog(logPath, msg) {
  if (!logPath) return;
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${formatClock()} ${msg}\n`, 'utf8');
  } catch {}
}

/** Parse Windows `tasklist.exe /FO CSV /NH` output and return matching PIDs. */
export function parseTasklistPids(stdout, matcher, excludePids = new Set()) {
  const pids = [];
  const seen = new Set();
  const matchesImage = typeof matcher === 'function'
    ? matcher
    : matcher instanceof RegExp
      ? name => matcher.test(name)
      : (() => {
          const allowed = new Set((Array.isArray(matcher) ? matcher : [matcher]).map(s => String(s || '').toLowerCase()));
          return name => allowed.has(String(name || '').toLowerCase());
        })();

  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = /^"([^"]+)","(\d+)"/.exec(line);
    if (!m || !matchesImage(m[1])) continue;
    const pid = Number(m[2]);
    if (!Number.isInteger(pid) || pid <= 0 || excludePids.has(pid) || seen.has(pid)) continue;
    seen.add(pid);
    pids.push(pid);
  }
  return pids;
}

function defaultListPids(matcher, excludePids) {
  const args = matcher === 'Antigravity.exe'
    ? ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH']
    : ['/FO', 'CSV', '/NH'];
  const res = spawnSync('tasklist.exe', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 8000
  });
  if (!res || res.error || res.status !== 0) return [];
  return parseTasklistPids(res.stdout, matcher, excludePids);
}

/** True when `filePath` lives inside `dir` (case-insensitive on Windows). */
export function isPathInside(filePath, dir) {
  if (!filePath || !dir) return false;
  const norm = p => resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();
  const f = norm(filePath);
  const d = norm(dir);
  return f === d || f.startsWith(d + '\\') || f.startsWith(d + '/');
}

/** language_server*.exe PIDs that belong to this Antigravity install only (other tools ship same-named binaries). */
function defaultListInstallLsPids(installDir, excludePids) {
  if (!installDir) return [];
  const script = "$ProgressPreference='SilentlyContinue'; Get-CimInstance Win32_Process -Filter \"Name LIKE 'language_server%'\" -Property ProcessId, ExecutablePath | ForEach-Object { \"$($_.ProcessId)|$($_.ExecutablePath)\" }";
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 10000
  });
  if (!res || res.error || res.status !== 0) return [];
  const pids = [];
  for (const line of String(res.stdout || '').split(/\r?\n/)) {
    const m = /^(\d+)\|(.+)$/.exec(line.trim());
    if (!m) continue;
    const pid = Number(m[1]);
    if (excludePids.has(pid) || !LANGUAGE_SERVER_IMAGE_RE.test(basename(m[2]))) continue;
    if (isPathInside(m[2], installDir)) pids.push(pid);
  }
  return pids;
}

function defaultGracefulKill(pids) {
  if (!pids?.length) return;
  try {
    spawnSync('taskkill.exe', pids.flatMap(p => ['/PID', String(p)]), {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5000
    });
  } catch {}
}

function defaultForceKill(pids) {
  if (!pids?.length) return;
  try {
    spawnSync('taskkill.exe', ['/F', ...pids.flatMap(p => ['/PID', String(p)])], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5000
    });
  } catch {}
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/** Execute a scheduled relaunch job: close Antigravity, optionally restore app.asar, and relaunch. */
export async function runRelaunchJob(jobPath, deps = {}) {
  if (!jobPath || typeof jobPath !== 'string' || !existsSync(jobPath)) {
    return { ok: false, error: 'job-not-found' };
  }

  let job;
  try {
    job = JSON.parse(readFileSync(jobPath, 'utf8'));
  } catch {
    return { ok: false, error: 'job-parse-error' };
  }

  if (!job || typeof job !== 'object' || !job.exe || !job.nonce) {
    return { ok: false, error: 'invalid-job' };
  }

  const sleep = deps.sleep || sleepMs;
  const excludePids = new Set([process.pid, process.ppid].filter(n => Number.isInteger(n) && n > 0));
  const listPids = deps.listPids || (matcher => defaultListPids(matcher, excludePids));
  const gracefulKill = deps.gracefulKill || defaultGracefulKill;
  const forceKill = deps.forceKill || defaultForceKill;
  const spawnProcess = deps.spawnProcess || spawn;
  const isPidAlive = deps.isPidAlive || defaultIsPidAlive;
  const env = deps.env || process.env;
  const installDir = job.installDir || dirname(job.exe);
  const listInstallLsPids = deps.listInstallLsPids || (deps.listPids
    ? () => listPids(LANGUAGE_SERVER_IMAGE_RE).filter(p => !excludePids.has(p))
    : () => defaultListInstallLsPids(installDir, excludePids));
  const portWaitMs = deps.portWaitMs ?? 20000;
  const statFile = deps.statFile || (p => { try { return statSync(p); } catch { return null; } });

  const settleMs = deps.settleMs ?? 350;
  const gracefulTimeoutMs = deps.gracefulTimeoutMs ?? 3500;
  const forceTimeoutMs = deps.forceTimeoutMs ?? 5000;
  const pollMs = deps.pollMs ?? 250;
  const retryCount = deps.retryCount ?? 20;
  const retryDelayMs = deps.retryDelayMs ?? 300;
  const verifyDelayMs = deps.verifyDelayMs ?? 1200;

  let restoredAsar = false;
  let restoreError = '';

  const writeStatus = (stage, extra = {}) => {
    try {
      atomicWriteJson(job.statusPath, {
        nonce: job.nonce,
        stage,
        ok: extra.ok ?? null,
        restoredAsar,
        ...(restoreError ? { restoreError } : {}),
        ...(extra.error ? { error: extra.error } : {}),
        ...(typeof extra.portVerified === 'boolean' ? { portVerified: extra.portVerified } : {}),
        pid: process.pid,
        at: Date.now()
      });
    } catch {}
  };

  const cleanupJobFile = () => {
    try {
      const cur = JSON.parse(readFileSync(jobPath, 'utf8'));
      if (cur?.nonce === job.nonce) unlinkSync(jobPath);
    } catch {}
  };

  writeStatus('worker-started');
  appendLog(job.logPath, `worker started pid=${process.pid} exe=${job.exe}`);
  await sleep(settleMs);

  // 1. Close running Antigravity.exe and language_server.exe processes
  writeStatus('closing-app');
  const waitUntilExited = async (matcher, timeoutMs) => {
    let remaining = listPids(matcher).filter(p => !excludePids.has(p));
    const deadline = Date.now() + timeoutMs;
    while (remaining.length && Date.now() < deadline) {
      await sleep(pollMs);
      remaining = listPids(matcher).filter(p => !excludePids.has(p));
    }
    return remaining;
  };

  let appPids = listPids(ANTIGRAVITY_IMAGE_RE).filter(p => !excludePids.has(p));
  if (appPids.length) {
    appendLog(job.logPath, `graceful close Antigravity pids=${appPids.join(',')}`);
    gracefulKill(appPids);
    appPids = await waitUntilExited(ANTIGRAVITY_IMAGE_RE, gracefulTimeoutMs);
    if (appPids.length) {
      appendLog(job.logPath, `force kill Antigravity pids=${appPids.join(',')}`);
      forceKill(appPids);
      await waitUntilExited(ANTIGRAVITY_IMAGE_RE, forceTimeoutMs);
    }
  }

  const needsAsarRestore = Boolean(job.asarBackupPath && job.asarPath && existsSync(job.asarBackupPath));

  // Only a legacy app.asar restore needs the language server gone (it respawns sidecars that
  // would lock the file). A plain relaunch leaves it alone: Antigravity frees its port itself.
  if (needsAsarRestore) {
    const lsPids = listInstallLsPids();
    if (lsPids.length) {
      appendLog(job.logPath, `force kill language_server pids=${lsPids.join(',')}`);
      forceKill(lsPids);
      const deadline = Date.now() + 2500;
      while (listInstallLsPids().length && Date.now() < deadline) await sleep(pollMs);
    }
  }

  // 2. Restore app.asar from backup if present
  if (needsAsarRestore) {
    writeStatus('restoring-asar');
    for (let i = 0; i < retryCount; i++) {
      const stray = listPids(ANTIGRAVITY_IMAGE_RE).filter(p => !excludePids.has(p));
      if (stray.length) {
        forceKill(stray);
        await sleep(retryDelayMs);
        continue;
      }
      try {
        copyFileSync(job.asarBackupPath, job.asarPath);
        unlinkSync(job.asarBackupPath);
        restoredAsar = true;
        restoreError = '';
        appendLog(job.logPath, 'restored app.asar from app.asar.orig.bak');
        break;
      } catch (err) {
        restoreError = err?.message || String(err);
        await sleep(retryDelayMs);
      }
    }
    if (!restoredAsar && restoreError) {
      appendLog(job.logPath, `app.asar restore failed: ${restoreError}`);
    }
  }

  // 3. Relaunch Antigravity cleanly outside the Sidecar environment
  writeStatus('launching-app');
  appendLog(job.logPath, `launching ${job.exe} ${(job.args || []).join(' ')}`);
  let child = null;
  let spawnErr = '';
  const launchedAt = Date.now();
  try {
    child = spawnProcess(job.exe, Array.isArray(job.args) ? job.args : [], {
      cwd: dirname(job.exe),
      env: buildCleanTargetEnv(env),
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child?.on?.('error', err => { spawnErr = err?.message || String(err); });
    child?.unref?.();
  } catch (err) {
    spawnErr = err?.message || String(err);
  }

  await sleep(verifyDelayMs);

  let verified = false;
  if (!spawnErr) {
    if (child?.pid && isPidAlive(child.pid)) {
      verified = true;
    } else if (!deps.isPidAlive) {
      verified = listPids(ANTIGRAVITY_IMAGE_RE).some(p => !excludePids.has(p));
    }
  }

  // 4. Confirm the new session really exposes the debug port (a fresh DevToolsActivePort),
  //    not merely that a process started.
  let portVerified = null;
  if (verified && job.portFile && portWaitMs > 0) {
    writeStatus('waiting-debug-port');
    portVerified = false;
    const deadline = Date.now() + portWaitMs;
    while (Date.now() < deadline) {
      const st = statFile(job.portFile);
      if (st && st.mtimeMs >= launchedAt - 2000 && st.size > 0) {
        portVerified = true;
        break;
      }
      await sleep(Math.max(pollMs, 250));
    }
    appendLog(job.logPath, `debug port ${portVerified ? 'verified' : 'not detected'} (${job.portFile})`);
  }

  const finalError = spawnErr || (!verified ? 'launch-failed' : '');
  writeStatus(verified ? 'done' : 'failed', {
    ok: verified,
    ...(portVerified !== null ? { portVerified } : {}),
    ...(finalError ? { error: finalError } : {})
  });
  appendLog(job.logPath, `done ok=${verified} restoredAsar=${restoredAsar}${finalError ? ` error=${finalError}` : ''}`);
  cleanupJobFile();

  return {
    ok: verified,
    restoredAsar,
    ...(restoreError ? { restoreError } : {}),
    ...(finalError ? { error: finalError } : {})
  };
}

function isSameCli(argvPath, modulePath) {
  if (!argvPath || !modulePath) return false;
  let a = resolve(argvPath);
  let b = resolve(modulePath);
  try { a = realpathSync.native(a); } catch {}
  try { b = realpathSync.native(b); } catch {}
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

const thisFile = fileURLToPath(import.meta.url);
if (isSameCli(process.argv[1], thisFile)) {
  const jobArg = process.argv[2];
  if (process.platform === 'win32' && process.env.AGY_RTL_FROM_CMD === '1' && jobArg) {
    const childEnv = { ...process.env };
    delete childEnv.AGY_RTL_FROM_CMD;
    let detachedChild = null;
    try {
      detachedChild = spawn(process.execPath, [thisFile, jobArg], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: childEnv
      });
      detachedChild?.on?.('error', () => {});
    } catch {}
    if (detachedChild?.pid > 0) {
      detachedChild.unref();
      process.exit(0);
    }
  }

  runRelaunchJob(jobArg).then(res => {
    process.exitCode = res?.ok ? 0 : 1;
  });
}
