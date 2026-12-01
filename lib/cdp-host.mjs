import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { configureShortcuts, devToolsPortFile } from './launcher.mjs';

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
  pollIntervalMs = 2500
} = {}) {
  const css = readFileSync(join(pluginDir, 'assets', 'agy-rtl.css'), 'utf8');
  const js = readFileSync(join(pluginDir, 'assets', 'agy-rtl.js'), 'utf8');
  const bundleHash = createHash('sha256').update(`${version}\n${css}\n${js}`).digest('hex').slice(0, 16);
  const activePortPath = devToolsPortFile({ platform, env, home, portFile });

  const clients = new Map();
  let stopped = false;
  let polling = false;
  let missingPortPolls = 0;
  let shortcutsHealed = false;
  let lastError = '';
  let lastPort = 0;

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
        missingPortPolls++;
        lastError = 'debug-port-missing';
        if (missingPortPolls === 2 && !shortcutsHealed) {
          shortcutsHealed = true;
          try { configureShortcuts({ platform, env, home }); } catch {}
        }
        return;
      }

      const rawPort = readFileSync(activePortPath, 'utf8').split(/\r?\n/)[0]?.trim();
      const port = Number(rawPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        lastError = 'invalid-port';
        return;
      }
      lastPort = port;

      const resp = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!resp.ok) {
        lastError = `http-${resp.status}`;
        return;
      }
      const targets = await resp.json();
      if (!Array.isArray(targets)) return;

      missingPortPolls = 0;
      lastError = '';

      const eligible = targets.filter(t => isTargetEligible(t) && t.webSocketDebuggerUrl);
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

  void poll();
  const timer = setInterval(() => { void poll(); }, pollIntervalMs);
  timer.unref?.();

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
        connected: readyCount > 0,
        targetCount: readyCount,
        lastError
      };
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      const disposeExpr = buildDisposeScript();
      await Promise.allSettled([...clients.values()].map(c => evalOnClient(c, disposeExpr)));
      for (const c of clients.values()) c.cdp.close();
      clients.clear();
    }
  };
}
