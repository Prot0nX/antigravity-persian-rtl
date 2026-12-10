import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { devToolsPortFile } from './launcher.mjs';

const SWARM_TARGET_RE = /^plugin:\/\/swarm--/i;

export function isTargetEligible(target) {
  if (!target || typeof target !== 'object') return false;
  const rawUrl = String(target.url || '');
  if (!rawUrl || rawUrl.startsWith('devtools://')) return false;
  if (target.type === 'iframe') return SWARM_TARGET_RE.test(rawUrl);
  if (target.type !== 'page') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
  } catch {
    return false;
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLoopbackHttpPage(target) {
  if (!target || target.type !== 'page') return false;
  try {
    const parsed = new URL(String(target.url || ''));
    return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Targets to inject into. The Hub is an https loopback page today; if a future
 * Antigravity build serves it over plain http, fall back to http loopback pages
 * titled "Antigravity", so an update cannot silently stop the injection.
 */
export function selectInjectionTargets(targets = []) {
  const list = Array.isArray(targets) ? targets.filter(t => t && t.webSocketDebuggerUrl) : [];
  const eligible = list.filter(isTargetEligible);
  if (!eligible.some(t => t.type === 'page')) {
    for (const t of list) {
      if (isLoopbackHttpPage(t) && /antigravity/i.test(String(t.title || ''))) eligible.push(t);
    }
  }
  return eligible;
}

/** Classifies a failed DevTools HTTP probe. "Refused" means nothing listens: the switch is absent or the file is stale. */
export function classifyProbeError(err) {
  const code = err?.cause?.code || err?.code || '';
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EADDRNOTAVAIL') return 'port-unreachable';
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'timeout';
  return 'probe-error';
}

/**
 * True when a /json/version payload belongs to the browser recorded in DevToolsActivePort.
 * Line 2 of that file is the browser endpoint path (`/devtools/browser/<id>`).
 */
export function isMatchingBrowser(info, browserPath = '') {
  const wsUrl = info && typeof info === 'object' ? String(info.webSocketDebuggerUrl || '') : '';
  if (!wsUrl) return false;
  let path = '';
  try { path = new URL(wsUrl).pathname; } catch { return false; }
  if (browserPath) return path === browserPath;
  return path.startsWith('/devtools/browser/');
}

export function buildInjectionScript({ version, css, js, hash, prefs }) {
  return `(() => {
  try {
    if (!document || !document.head || !document.documentElement) return 'not-ready';
    const nextHash = ${JSON.stringify(hash)};
    const nextPrefs = ${JSON.stringify(prefs)};
    if (globalThis.__agyPersianRtl && globalThis.__agyPersianRtl.hash === nextHash && document.getElementById('agy-persian-rtl-style')) {
      globalThis.__agyPersianRtl.applyPrefs?.(nextPrefs);
      return 'synced';
    }
    let style = document.getElementById('agy-persian-rtl-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'agy-persian-rtl-style';
      document.head.appendChild(style);
    }
    style.textContent = ${JSON.stringify(css)};
    globalThis.__agyPersianRtlNextVersion = ${JSON.stringify(version)};
    globalThis.__agyPersianRtlNextHash = nextHash;
    globalThis.__agyPersianRtlInitialPrefs = nextPrefs;
    ${js}
    if (!globalThis.__agyPersianRtl) return 'error:not-booted';
    return 'injected';
  } catch (err) {
    return 'error:' + (err && err.message ? err.message : String(err));
  }
})();`;
}

export function buildDisposeScript() {
  return `(() => {
  try {
    globalThis.__agyPersianRtl?.dispose?.();
    const s = document.getElementById?.('agy-persian-rtl-style');
    if (s && s.parentElement) s.parentElement.removeChild(s);
    return 'disposed';
  } catch (_) {
    return 'error';
  }
})();`;
}

export function connectCdp(wsUrl, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    const pending = new Map();
    let seq = 0;

    const timer = setTimeout(() => {
      try { socket.close(); } catch {}
      reject(new Error('CDP connection timeout'));
    }, timeoutMs);

    const cleanupPending = (reason) => {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(reason));
      }
      pending.clear();
    };

    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP socket error'));
    });

    socket.addEventListener('close', () => cleanupPending('CDP socket closed'));

    socket.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (!msg || typeof msg.id !== 'number') return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
      else entry.resolve(msg.result);
    });

    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve({
        socket,
        send(method, params = {}) {
          if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('CDP socket closed'));
          return new Promise((res, rej) => {
            const id = ++seq;
            const callTimer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`${method} timeout`));
            }, 5000);
            pending.set(id, { resolve: res, reject: rej, timer: callTimer });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
          cleanupPending('CDP closed');
          try { socket.close(); } catch {}
        }
      });
    });
  });
}

export function startCdpHost({
  pluginDir,
  settingsStore,
  version = '3.0.0',
  platform = process.platform,
  env = process.env,
  home = homedir(),
  portFile,
  pollIntervalMs = 2500,
  fastPollIntervalMs = 1000,
  fastPollWindowMs = 20_000,
  keepAlive = false,
  onDebugPortReady,
  onDebugPortMissing
} = {}) {
  const css = readFileSync(join(pluginDir, 'assets', 'agy-rtl.css'), 'utf8');
  const js = readFileSync(join(pluginDir, 'assets', 'agy-rtl.js'), 'utf8');
  const bundleHash = createHash('sha256').update(`${version}\n${css}\n${js}`).digest('hex').slice(0, 16);
  const activePortPath = devToolsPortFile({ platform, env, home, portFile });

  const clients = new Map();
  let stopped = false;
  let polling = false;
  let lastError = '';
  let lastPort = 0;
  let debugPort = 'unknown';
  let missingReason = '';
  let validatedPort = null;
  const startedAt = Date.now();

  const markReady = () => {
    debugPort = 'ready';
    missingReason = '';
    try { onDebugPortReady?.(); } catch {}
  };
  const markMissing = (reason) => {
    debugPort = 'missing';
    missingReason = reason;
    lastError = reason;
    try { onDebugPortMissing?.({ reason }); } catch {}
  };

  const evalOnClient = async (client, expression) => {
    const res = await client.cdp.send('Runtime.evaluate', { expression, returnByValue: true });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Runtime.evaluate exception');
    }
    return res?.result?.value;
  };

  const injectClient = async (client) => {
    const prefs = settingsStore.get();
    const expr = buildInjectionScript({ version, css, js, hash: bundleHash, prefs });
    const result = await evalOnClient(client, expr);
    if (typeof result === 'string' && result.startsWith('error:')) {
      client.ready = false;
      throw new Error(result);
    }
    client.ready = true;
    client.lastInjected = Date.now();
  };

  const poll = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      if (!existsSync(activePortPath)) {
        markMissing('port-file-missing');
        return;
      }

      let rawPort = '';
      let browserPath = '';
      try {
        const lines = readFileSync(activePortPath, 'utf8').split(/\r?\n/);
        rawPort = lines[0]?.trim() || '';
        browserPath = lines[1]?.trim() || '';
      } catch {
        markMissing('port-file-unreadable');
        return;
      }
      const port = Number(rawPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        markMissing('invalid-port');
        return;
      }
      lastPort = port;

      // A stale file's ephemeral port may since have been taken by another local server
      // (other sidecars bind loopback ports too). Confirm it is *this* browser once per
      // port/id pair: /json/version must report the id written in the file's second line.
      if (!validatedPort || validatedPort.port !== port || validatedPort.browserPath !== browserPath) {
        validatedPort = null;
        let versionResp;
        try {
          versionResp = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3000) });
        } catch (err) {
          const kind = classifyProbeError(err);
          if (kind === 'port-unreachable') markMissing('port-unreachable');
          else lastError = kind;
          return;
        }
        let info = null;
        try { info = versionResp.ok ? await versionResp.json() : null; } catch {}
        if (!isMatchingBrowser(info, browserPath)) {
          markMissing('port-foreign');
          return;
        }
        validatedPort = { port, browserPath };
      }

      let resp;
      try {
        resp = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      } catch (err) {
        // A leftover DevToolsActivePort whose port refuses connections means this
        // session runs without the debug switch (e.g. right after an update).
        const kind = classifyProbeError(err);
        if (kind === 'port-unreachable') markMissing('port-unreachable');
        else lastError = kind;
        return;
      }
      if (!resp.ok) {
        validatedPort = null;
        markMissing('port-foreign');
        return;
      }
      const targets = await resp.json();
      if (!Array.isArray(targets)) {
        validatedPort = null;
        markMissing('port-foreign');
        return;
      }

      lastError = '';
      markReady();

      const eligible = selectInjectionTargets(targets);
      const activeIds = new Set(eligible.map(t => t.id));

      for (const [id, client] of clients.entries()) {
        if (!activeIds.has(id) || client.cdp.socket.readyState !== WebSocket.OPEN) {
          client.cdp.close();
          clients.delete(id);
        }
      }

      for (const target of eligible) {
        if (clients.has(target.id)) {
          const existing = clients.get(target.id);
          // Re-verify bundle presence if target navigated or reloaded
          try {
            const alive = await evalOnClient(existing, 'Boolean(globalThis.__agyPersianRtl && document.getElementById("agy-persian-rtl-style"))');
            if (!alive) await injectClient(existing);
          } catch {
            existing.cdp.close();
            clients.delete(target.id);
          }
          continue;
        }
        try {
          const cdp = await connectCdp(target.webSocketDebuggerUrl);
          const client = { id: target.id, title: target.title || '', url: target.url || '', cdp, lastInjected: 0, ready: false };
          clients.set(target.id, client);
          await injectClient(client);
        } catch (err) {
          lastError = err.message;
        }
      }
    } catch (err) {
      lastError = err.message;
    } finally {
      polling = false;
    }
  };

  // Poll quickly right after start so RTL shows up as soon as the window does,
  // then settle to the normal interval.
  let timer = null;
  const scheduleNext = () => {
    if (stopped) return;
    const delay = Date.now() - startedAt < fastPollWindowMs ? fastPollIntervalMs : pollIntervalMs;
    timer = setTimeout(() => { void poll().finally(scheduleNext); }, delay);
    if (!keepAlive) timer.unref?.();
  };
  void poll().finally(scheduleNext);

  return {
    bundleHash,
    async pushSettings(nextPrefs) {
      await poll();
      const applyExpr = `globalThis.__agyPersianRtl?.applyPrefs ? (globalThis.__agyPersianRtl.applyPrefs(${JSON.stringify(nextPrefs)}), 'ok') : 'missing'`;
      await Promise.allSettled([...clients.values()].map(async (c) => {
        try {
          const res = await evalOnClient(c, applyExpr);
          if (res === 'missing') await injectClient(c);
          else c.ready = true;
        } catch (err) {
          c.ready = false;
          lastError = err.message;
        }
      }));
    },
    async rescanAll() {
      await poll();
      const rescanExpr = `globalThis.__agyPersianRtl?.rescan ? (globalThis.__agyPersianRtl.rescan(), 'ok') : 'missing'`;
      await Promise.allSettled([...clients.values()].map(async (c) => {
        try {
          const res = await evalOnClient(c, rescanExpr);
          if (res === 'missing') await injectClient(c);
        } catch {}
      }));
    },
    health() {
      const readyCount = [...clients.values()].filter(c => c.ready).length;
      return {
        version,
        bundleHash,
        port: lastPort,
        portFileExists: existsSync(activePortPath),
        debugPort,
        missingReason,
        connected: readyCount > 0,
        targetCount: readyCount,
        lastError
      };
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      const disposeExpr = buildDisposeScript();
      await Promise.allSettled([...clients.values()].map(c => evalOnClient(c, disposeExpr)));
      for (const c of clients.values()) c.cdp.close();
      clients.clear();
    }
  };
}

/**
 * One-shot probe of DevToolsActivePort + browser identity + eligible targets.
 * Used by the standalone GUI manager so it can report live CDP health and push
 * settings without running a persistent polling loop.
 */
export async function probeCdpState({
  platform = process.platform,
  env = process.env,
  home = homedir(),
  portFile,
  timeoutMs = 1500
} = {}) {
  const activePortPath = devToolsPortFile({ platform, env, home, portFile });
  const portFileExists = existsSync(activePortPath);
  if (!portFileExists) {
    return {
      portFileExists: false,
      port: 0,
      status: 'missing',
      reason: 'port-file-missing',
      targetCount: 0,
      targets: []
    };
  }

  let rawPort = '';
  let browserPath = '';
  try {
    const lines = readFileSync(activePortPath, 'utf8').split(/\r?\n/);
    rawPort = lines[0]?.trim() || '';
    browserPath = lines[1]?.trim() || '';
  } catch {
    return {
      portFileExists: true,
      port: 0,
      status: 'error',
      reason: 'port-file-unreadable',
      targetCount: 0,
      targets: []
    };
  }

  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      portFileExists: true,
      port: 0,
      status: 'error',
      reason: 'invalid-port',
      targetCount: 0,
      targets: []
    };
  }

  try {
    const verResp = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    const info = verResp.ok ? await verResp.json().catch(() => null) : null;
    if (!isMatchingBrowser(info, browserPath)) {
      return {
        portFileExists: true,
        port,
        status: 'foreign',
        reason: 'port-foreign',
        targetCount: 0,
        targets: []
      };
    }

    const listResp = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!listResp.ok) {
      return {
        portFileExists: true,
        port,
        status: 'foreign',
        reason: 'port-foreign',
        targetCount: 0,
        targets: []
      };
    }
    const rawTargets = await listResp.json().catch(() => null);
    if (!Array.isArray(rawTargets)) {
      return {
        portFileExists: true,
        port,
        status: 'foreign',
        reason: 'port-foreign',
        targetCount: 0,
        targets: []
      };
    }
    const eligible = selectInjectionTargets(rawTargets);
    return {
      portFileExists: true,
      port,
      status: 'ready',
      reason: '',
      targetCount: eligible.length,
      targets: eligible
    };
  } catch (err) {
    const kind = classifyProbeError(err);
    return {
      portFileExists: true,
      port,
      status: kind === 'port-unreachable' ? 'stale' : 'error',
      reason: kind,
      targetCount: 0,
      targets: []
    };
  }
}

/**
 * One-shot live sync of preferences onto already-open Antigravity CDP targets.
 * Falls back to full bundle injection if a target hasn't been booted yet.
 */
export async function pushSettingsOnce({
  pluginDir,
  prefs,
  version = '3.1.0',
  platform = process.platform,
  env = process.env,
  home = homedir(),
  portFile,
  timeoutMs = 2500
} = {}) {
  const probe = await probeCdpState({ platform, env, home, portFile, timeoutMs });
  if (probe.status !== 'ready' || probe.targets.length === 0) {
    return { pushed: 0, total: probe.targetCount, status: probe.status, reason: probe.reason };
  }

  let css = '';
  let js = '';
  let bundleHash = '';
  const ensureBundle = () => {
    if (bundleHash) return;
    css = readFileSync(join(pluginDir, 'assets', 'agy-rtl.css'), 'utf8');
    js = readFileSync(join(pluginDir, 'assets', 'agy-rtl.js'), 'utf8');
    bundleHash = createHash('sha256').update(`${version}\n${css}\n${js}`).digest('hex').slice(0, 16);
  };

  let pushed = 0;
  await Promise.allSettled(probe.targets.map(async (target) => {
    let cdp;
    try {
      cdp = await connectCdp(target.webSocketDebuggerUrl, timeoutMs);
      const applyExpr = `globalThis.__agyPersianRtl?.applyPrefs ? (globalThis.__agyPersianRtl.applyPrefs(${JSON.stringify(prefs)}), 'ok') : 'missing'`;
      const res = await cdp.send('Runtime.evaluate', { expression: applyExpr, returnByValue: true });
      if (res?.result?.value === 'ok') {
        pushed++;
        return;
      }
      if (pluginDir) {
        ensureBundle();
        const injectExpr = buildInjectionScript({ version, css, js, hash: bundleHash, prefs });
        const inj = await cdp.send('Runtime.evaluate', { expression: injectExpr, returnByValue: true });
        if (!inj?.exceptionDetails && !String(inj?.result?.value || '').startsWith('error:')) {
          pushed++;
        }
      }
    } catch {
      // Ignore individual target failures so remaining windows still sync
    } finally {
      try { cdp?.close(); } catch {}
    }
  }));

  return { pushed, total: probe.targets.length, status: probe.status, reason: '' };
}
