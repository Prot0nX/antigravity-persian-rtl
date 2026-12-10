// Update-resilience tests: everything that keeps RTL alive after Antigravity updates.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { classifyProbeError, isMatchingBrowser, selectInjectionTargets, startCdpHost } from '../lib/cdp-host.mjs';
import { appFingerprint, createRecoveryGuardian, decideRecovery, promptText, readGuardianState } from '../lib/guardian.mjs';
import {
  buildShortcutHealScript,
  isAntigravityAppExe,
  powertoolsState,
  relaunchInFlight,
  resolveAntigravityExecutable,
  scheduleRelaunchWithDebugPort,
  shortcutScanDirs
} from '../lib/launcher.mjs';
import { createSettingsStore, sanitizeSettings } from '../lib/settings.mjs';
import { isPathInside, runRelaunchJob } from '../scripts/relaunch-worker.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeFakeInstall(root) {
  const installDir = join(root, 'Programs', 'antigravity');
  mkdirSync(join(installDir, 'resources'), { recursive: true });
  const exe = join(installDir, 'Antigravity.exe');
  writeFileSync(exe, 'exe-v1', 'utf8');
  writeFileSync(join(installDir, 'resources', 'app.asar'), 'asar-v1', 'utf8');
  return { installDir, exe };
}

function simulateUpdate(installDir) {
  writeFileSync(join(installDir, 'resources', 'app.asar'), 'asar-v2-with-more-bytes', 'utf8');
}

test('decideRecovery: silent relaunch only for a freshly started updated build', () => {
  const base = { platform: 'win32', mode: 'auto', fingerprint: 'B', lastGoodFingerprint: 'A', appAgeMs: 20_000, now: 1_000_000 };
  const cases = [
    [{}, 'auto-relaunch', 'post-update'],
    [{ platform: 'linux' }, 'none', 'unsupported-platform'],
    [{ mode: 'off' }, 'none', 'recovery-off'],
    [{ rtlEnabled: false }, 'none', 'rtl-disabled'],
    [{ sessionHandled: true }, 'none', 'already-handled-session'],
    [{ relaunchInFlight: true }, 'none', 'relaunch-in-flight'],
    [{ powertoolsActive: true }, 'none', 'deferred-to-powertools'],
    [{ mode: 'prompt' }, 'prompt', 'post-update'],
    [{ appAgeMs: 10 * 60_000 }, 'prompt', 'app-not-fresh'],
    [{ appAgeMs: null }, 'prompt', 'app-not-fresh'],
    [{ autoAttempts: 2 }, 'prompt', 'auto-attempts-exhausted'],
    [{ fingerprint: 'A' }, 'prompt', 'debug-port-missing'],
    [{ lastGoodFingerprint: '' }, 'prompt', 'debug-port-missing'],
    [{ fingerprint: 'A', lastPromptAt: 1_000_000 - 60_000 }, 'none', 'prompt-cooldown']
  ];
  for (const [overrides, action, reason] of cases) {
    assert.deepEqual(decideRecovery({ ...base, ...overrides }), { action, reason }, JSON.stringify(overrides));
  }
  assert.match(promptText('post-update'), /به‌روزرسانی/);
  assert.doesNotMatch(promptText('debug-port-missing'), /به‌روزرسانی شده/);
});

test('settings accept only known recovery modes', () => {
  assert.equal(sanitizeSettings({}).recovery, 'auto');
  assert.equal(sanitizeSettings({ recovery: 'prompt' }).recovery, 'prompt');
  assert.equal(sanitizeSettings({ recovery: 'off' }).recovery, 'off');
  assert.equal(sanitizeSettings({ recovery: 'yolo' }).recovery, 'auto');
});

test('appFingerprint changes when Antigravity is updated', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-fp-'));
  try {
    const { installDir, exe } = makeFakeInstall(dir);
    const before = appFingerprint(exe);
    assert.ok(before.length > 0);
    assert.equal(appFingerprint(exe), before, 'stable while nothing changes');
    simulateUpdate(installDir);
    assert.notEqual(appFingerprint(exe), before);
    assert.equal(appFingerprint(''), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function guardianHarness(root, { env = {}, settings = {}, powertools = { enabled: false }, appAgeMs = 15_000, inFlight = { inFlight: false } } = {}) {
  const { installDir, exe } = makeFakeInstall(root);
  const dataDir = join(root, 'data');
  const calls = { schedule: [], prompt: [], heal: 0 };
  let clock = 5_000_000;
  const make = (overrideEnv = env) => createRecoveryGuardian({
    dataDir,
    pluginDir: repoRoot,
    home: root,
    env: { ANTIGRAVITY_LS_ADDRESS: 'localhost:1111', ...overrideEnv },
    platform: 'win32',
    execPath: exe,
    getSettings: () => ({ enabled: true, recovery: 'auto', ...settings }),
    schedule: opts => { calls.schedule.push(opts); return { scheduled: true, nonce: 'n' }; },
    heal: async () => { calls.heal++; return { updated: 1 }; },
    prompt: async args => { calls.prompt.push(args); return false; },
    appStartTime: async () => ({ startedAt: clock - appAgeMs, source: 'test' }),
    getPowertools: () => powertools,
    getInFlight: () => inFlight,
    now: () => clock,
    options: { confirmMissingPolls: 2 }
  });
  return { installDir, exe, dataDir, calls, make, tick: ms => { clock += ms; } };
}

async function reportMissing(guardian, times = 2) {
  for (let i = 0; i < times; i++) guardian.onDebugPortMissing({ reason: 'port-file-missing' });
  await guardian.idle();
}

test('guardian relaunches once after an update, then records the new build as good', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-guard-'));
  try {
    const h = guardianHarness(dir);
    // Session 1: debug port works -> fingerprint remembered.
    const g1 = h.make();
    g1.onDebugPortReady();
    const goodBefore = readGuardianState(h.dataDir).lastGoodFingerprint;
    assert.ok(goodBefore);

    // Update installed; updater relaunches without the switch.
    simulateUpdate(h.installDir);
    const g2 = h.make();
    await reportMissing(g2, 1);
    assert.equal(h.calls.schedule.length, 0, 'one missing poll is not enough to act');
    await reportMissing(g2, 1);
    assert.equal(h.calls.heal, 1, 'shortcuts are repaired first');
    assert.equal(h.calls.schedule.length, 1, 'post-update start triggers one silent relaunch');
    assert.equal(h.calls.schedule[0].skipShortcuts, true);
    assert.equal(g2.status().lastDecision.action, 'auto-relaunch');
    assert.equal(readGuardianState(h.dataDir).autoAttempts.count, 1);

    // More missing polls in the same process never schedule again.
    await reportMissing(g2, 3);
    assert.equal(h.calls.schedule.length, 1);

    // A restarted sidecar in the same app session does nothing either.
    const g2b = h.make();
    await reportMissing(g2b, 2);
    assert.equal(h.calls.schedule.length, 1);
    assert.equal(g2b.status().lastDecision.reason, 'already-handled-session');

    // Relaunched session has the port -> new build becomes the good one, attempts reset.
    const g3 = h.make({ ANTIGRAVITY_LS_ADDRESS: 'localhost:2222' });
    g3.onDebugPortReady();
    const st = readGuardianState(h.dataDir);
    assert.notEqual(st.lastGoodFingerprint, goodBefore);
    assert.equal(st.autoAttempts, undefined);
    assert.ok(st.lastUpdateRecoveredAt > 0);
    assert.ok(g3.status().lastUpdateRecoveredAt > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guardian caps silent relaunches per build and falls back to asking', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-guard-cap-'));
  try {
    const h = guardianHarness(dir);
    h.make().onDebugPortReady();
    simulateUpdate(h.installDir);
    for (const ls of ['localhost:3001', 'localhost:3002']) {
      await reportMissing(h.make({ ANTIGRAVITY_LS_ADDRESS: ls }), 2);
    }
    assert.equal(h.calls.schedule.length, 2);
    const g = h.make({ ANTIGRAVITY_LS_ADDRESS: 'localhost:3003' });
    await reportMissing(g, 2);
    assert.equal(h.calls.schedule.length, 2, 'no third silent relaunch for the same build');
    assert.equal(h.calls.prompt.length, 1);
    assert.equal(g.status().lastDecision.reason, 'auto-attempts-exhausted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guardian never kills a long-running session, defers to powertools, and trusts the debug env hint', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-guard-safe-'));
  try {
    // App running for 10 minutes (e.g. sidecar restarted mid-session) -> ask, don't kill.
    const old = guardianHarness(join(dir, 'old'), { appAgeMs: 10 * 60_000 });
    old.make().onDebugPortReady();
    simulateUpdate(old.installDir);
    const g = old.make({ ANTIGRAVITY_LS_ADDRESS: 'localhost:4001' });
    await reportMissing(g, 2);
    assert.equal(old.calls.schedule.length, 0);
    assert.equal(old.calls.prompt.length, 1);
    assert.equal(g.status().lastDecision.reason, 'app-not-fresh');

    // agy-powertools active -> only heal shortcuts.
    const pt = guardianHarness(join(dir, 'pt'), { powertools: { installed: true, enabled: true } });
    pt.make().onDebugPortReady();
    simulateUpdate(pt.installDir);
    const gp = pt.make({ ANTIGRAVITY_LS_ADDRESS: 'localhost:4002' });
    await reportMissing(gp, 2);
    assert.equal(pt.calls.schedule.length + pt.calls.prompt.length, 0);
    assert.equal(pt.calls.heal, 1);
    assert.equal(gp.status().lastDecision.reason, 'deferred-to-powertools');

    // Antigravity only forwards AGY_BROWSER_ACTIVE_PORT_FILE when started with the switch.
    const hint = guardianHarness(join(dir, 'hint'));
    hint.make().onDebugPortReady();
    simulateUpdate(hint.installDir);
    const gh = hint.make({ ANTIGRAVITY_LS_ADDRESS: 'localhost:4003', AGY_BROWSER_ACTIVE_PORT_FILE: 'x' });
    await reportMissing(gh, 5);
    assert.equal(hint.calls.schedule.length + hint.calls.prompt.length + hint.calls.heal, 0);

    // Once connected in this process, later failures are transient.
    const conn = guardianHarness(join(dir, 'conn'));
    const gc = conn.make();
    gc.onDebugPortReady();
    await reportMissing(gc, 5);
    assert.equal(conn.calls.schedule.length + conn.calls.prompt.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('guardian retries after a relaunch already in flight', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-guard-flight-'));
  try {
    const inFlight = { inFlight: true, by: 'agy-powertools' };
    const h = guardianHarness(dir, { inFlight });
    const g = h.make();
    await reportMissing(g, 2);
    assert.equal(g.status().lastDecision.reason, 'relaunch-in-flight');
    inFlight.inFlight = false;
    await reportMissing(g, 1);
    assert.equal(h.calls.prompt.length, 0, 'waits for the retry window');
    h.tick(60_000);
    await reportMissing(g, 1);
    assert.equal(h.calls.prompt.length, 1, 'no known-good build yet -> ask once');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('injection targets: https Hub + Swarm, http fallback only when no https Hub exists', () => {
  const ws = 'ws://127.0.0.1:1/devtools/page/x';
  const https = { id: '1', type: 'page', title: 'Antigravity', url: 'https://127.0.0.1:5000/', webSocketDebuggerUrl: ws };
  const swarm = { id: '2', type: 'iframe', url: 'plugin://swarm--swarm_board-1/', webSocketDebuggerUrl: ws };
  const httpHub = { id: '3', type: 'page', title: '(2) Antigravity', url: 'http://127.0.0.1:5001/', webSocketDebuggerUrl: ws };
  const httpOther = { id: '4', type: 'page', title: 'My dev server', url: 'http://localhost:3000/', webSocketDebuggerUrl: ws };
  const otherPlugin = { id: '5', type: 'iframe', url: 'plugin://agy-powertools--inspector-1/', webSocketDebuggerUrl: ws };
  const dataPage = { id: '6', type: 'page', url: 'data:text/html,<p>', webSocketDebuggerUrl: ws };

  assert.deepEqual(selectInjectionTargets([https, swarm, httpHub, otherPlugin, dataPage]).map(t => t.id), ['1', '2']);
  assert.deepEqual(selectInjectionTargets([swarm, httpHub, httpOther, otherPlugin]).map(t => t.id), ['2', '3']);
  assert.deepEqual(selectInjectionTargets([{ ...https, webSocketDebuggerUrl: '' }]).map(t => t.id), []);

  const refused = new TypeError('fetch failed');
  refused.cause = { code: 'ECONNREFUSED' };
  assert.equal(classifyProbeError(refused), 'port-unreachable');
  assert.equal(classifyProbeError(Object.assign(new Error('t'), { name: 'TimeoutError' })), 'timeout');
  assert.equal(classifyProbeError(new Error('other')), 'probe-error');

  assert.equal(isMatchingBrowser({ webSocketDebuggerUrl: 'ws://127.0.0.1:9/devtools/browser/abc' }, '/devtools/browser/abc'), true);
  assert.equal(isMatchingBrowser({ webSocketDebuggerUrl: 'ws://127.0.0.1:9/devtools/browser/abc' }, '/devtools/browser/zzz'), false);
  assert.equal(isMatchingBrowser({ webSocketDebuggerUrl: 'ws://127.0.0.1:9/devtools/browser/abc' }, ''), true);
  assert.equal(isMatchingBrowser({}, '/devtools/browser/abc'), false);
  assert.equal(isMatchingBrowser(null, ''), false);
});

test('cdp-host reports missing, stale (refused) and live debug ports', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-cdp-'));
  const settingsStore = createSettingsStore(join(dir, 'data'));
  const portFile = join(dir, 'DevToolsActivePort');
  const run = async () => {
    const events = [];
    const host = startCdpHost({
      pluginDir: repoRoot,
      settingsStore,
      portFile,
      fastPollIntervalMs: 20,
      pollIntervalMs: 20,
      onDebugPortReady: () => events.push('ready'),
      onDebugPortMissing: ({ reason }) => events.push(reason)
    });
    for (let i = 0; i < 100 && events.length < 2; i++) await new Promise(r => setTimeout(r, 20));
    const health = host.health();
    await host.stop();
    return { events, health };
  };
  try {
    let r = await run();
    assert.equal(r.events[0], 'port-file-missing');
    assert.equal(r.health.debugPort, 'missing');

    // Leftover file from a previous session whose port is closed now.
    const closed = createServer();
    await new Promise(res => closed.listen(0, '127.0.0.1', res));
    const deadPort = closed.address().port;
    await new Promise(res => closed.close(res));
    writeFileSync(portFile, `${deadPort}\n/devtools/browser/x\n`, 'utf8');
    r = await run();
    assert.equal(r.events[0], 'port-unreachable');

    // Fake DevTools endpoint that identifies as browser id "x".
    const live = createServer((req, res) => {
      if (req.url === '/json/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${live.address().port}/devtools/browser/x` }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(req.url === '/json/list' ? '[]' : '{}');
    });
    // Some unrelated local server that happens to own the reused port.
    const foreign = createServer((req, res) => { res.writeHead(404); res.end('Not found'); });
    await new Promise(res => live.listen(0, '127.0.0.1', res));
    await new Promise(res => foreign.listen(0, '127.0.0.1', res));
    try {
      writeFileSync(portFile, `${live.address().port}\n/devtools/browser/x\n`, 'utf8');
      r = await run();
      assert.equal(r.events[0], 'ready');
      assert.equal(r.health.debugPort, 'ready');
      assert.equal(r.health.connected, false, 'no window yet');

      // Same port, but the file names a different browser (port reused by another browser).
      writeFileSync(portFile, `${live.address().port}\n/devtools/browser/old-session\n`, 'utf8');
      r = await run();
      assert.equal(r.events[0], 'port-foreign');

      writeFileSync(portFile, `${foreign.address().port}\n/devtools/browser/x\n`, 'utf8');
      r = await run();
      assert.equal(r.events[0], 'port-foreign');
    } finally {
      await new Promise(res => live.close(res));
      await new Promise(res => foreign.close(res));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shortcut healing scans every launch location and only targets Antigravity.exe', () => {
  const dirs = shortcutScanDirs({
    home: 'C:\\Users\\u',
    env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming', OneDrive: 'C:\\Users\\u\\OneDrive', PUBLIC: 'C:\\Users\\Public', ProgramData: 'C:\\ProgramData' }
  });
  const joined = dirs.join('\n');
  assert.match(joined, /User Pinned\\TaskBar/);
  assert.match(joined, /OneDrive\\Desktop/);
  assert.match(joined, /Start Menu\\Programs/);
  assert.match(joined, /Public\\Desktop/);
  assert.equal(new Set(dirs.map(d => d.toLowerCase())).size, dirs.length, 'no duplicates');

  assert.equal(isAntigravityAppExe('C:\\x\\Antigravity.exe'), true);
  assert.equal(isAntigravityAppExe('C:\\x\\ANTIGRAVITY.EXE'), true);
  assert.equal(isAntigravityAppExe('C:\\x\\antigravity-tools.exe'), false);
  assert.equal(isAntigravityAppExe('C:\\x\\Antigravity IDE.exe'), false);
  assert.equal(isAntigravityAppExe('C:\\x\\Uninstall Antigravity.exe'), false);

  const script = buildShortcutHealScript({ exe: "C:\\Users\\o'brien\\Antigravity.exe", dirs: ["C:\\Users\\o'brien\\Desktop"] });
  assert.match(script, /--remote-debugging-port=0/);
  assert.match(script, /agy-powertools/);
  assert.match(script, /-ine 'Antigravity\.exe'/);
  assert.match(script, /o''brien/, 'single quotes are escaped for PowerShell');
  assert.match(script, /CommonPrograms/);
  assert.doesNotMatch(buildShortcutHealScript({ dirs: [], knownFolders: false }), /CommonPrograms/);
});

test('exe resolution prefers the running Antigravity.exe (survives install moves)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-exe-'));
  try {
    const moved = join(dir, 'Elsewhere', 'Antigravity.exe');
    mkdirSync(dirname(moved), { recursive: true });
    writeFileSync(moved, '', 'utf8');
    const { exe: standard } = makeFakeInstall(join(dir, 'Local'));
    const env = { LOCALAPPDATA: join(dir, 'Local'), ProgramFiles: join(dir, 'PF') };
    assert.equal(resolveAntigravityExecutable({ platform: 'win32', env, home: dir, execPath: moved }), moved);
    assert.equal(resolveAntigravityExecutable({ platform: 'win32', env, home: dir, execPath: join(dir, 'node.exe') }), standard);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('powertools detection and in-flight relaunch guard', () => {
  const home = mkdtempSync(join(tmpdir(), 'agy-rtl-pt-'));
  try {
    assert.deepEqual(powertoolsState({ home }), { installed: false, enabled: false });
    const ptPlugin = join(home, '.gemini', 'config', 'plugins', 'agy-powertools');
    mkdirSync(ptPlugin, { recursive: true });
    writeFileSync(join(ptPlugin, 'plugin.json'), '{"name":"agy-powertools"}', 'utf8');
    assert.deepEqual(powertoolsState({ home }), { installed: true, enabled: true });
    writeFileSync(join(home, '.gemini', 'config', 'config.json'), JSON.stringify({ plugins: { 'agy-powertools': { enabled: false } } }), 'utf8');
    assert.deepEqual(powertoolsState({ home }), { installed: true, enabled: false });

    const dataDir = join(home, '.gemini', 'antigravity', 'plugin_data', 'antigravity-persian-rtl');
    assert.equal(relaunchInFlight({ dataDir, home }).inFlight, false);

    const ptData = join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
    mkdirSync(join(ptData, 'jobs'), { recursive: true });
    writeFileSync(join(ptData, 'jobs', 'job.json'), '{}', 'utf8');
    assert.deepEqual(relaunchInFlight({ dataDir, home }), { inFlight: true, by: 'agy-powertools', stage: 'job-pending' });

    const localAppData = join(home, 'Local');
    makeFakeInstall(localAppData);
    const res = scheduleRelaunchWithDebugPort({
      pluginDir: repoRoot,
      dataDir,
      platform: 'win32',
      env: { LOCALAPPDATA: localAppData, SystemRoot: 'C:\\Windows' },
      home,
      skipShortcuts: true,
      spawnProcess: () => { throw new Error('must not spawn while another relaunch is in flight'); }
    });
    assert.deepEqual(res, { scheduled: false, reason: 'relaunch-in-progress', by: 'agy-powertools' });

    rmSync(join(ptData, 'jobs', 'job.json'));
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, 'relaunch-status.json'), JSON.stringify({ nonce: 'a', stage: 'closing-app', at: Date.now() }), 'utf8');
    assert.equal(relaunchInFlight({ dataDir, home }).by, 'self');
    writeFileSync(join(dataDir, 'relaunch-status.json'), JSON.stringify({ nonce: 'a', stage: 'done', at: Date.now() }), 'utf8');
    assert.equal(relaunchInFlight({ dataDir, home }).inFlight, false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('relaunch worker leaves language_server alone without an asar restore and verifies the debug port', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-rtl-worker2-'));
  try {
    assert.equal(isPathInside('C:\\A\\antigravity\\resources\\bin\\language_server.exe', 'C:\\a\\Antigravity'), true);
    assert.equal(isPathInside('C:\\A\\other\\language_server.exe', 'C:\\A\\antigravity'), false);
    assert.equal(isPathInside('C:\\A\\antigravity-old\\x.exe', 'C:\\A\\antigravity'), false);

    const jobPath = join(dir, 'relaunch-job.json');
    const statusPath = join(dir, 'relaunch-status.json');
    const portFile = join(dir, 'DevToolsActivePort');
    writeFileSync(jobPath, JSON.stringify({
      nonce: 'nonce-2',
      exe: join(dir, 'Antigravity.exe'),
      args: ['--remote-debugging-port=0'],
      asarPath: join(dir, 'resources', 'app.asar'),
      asarBackupPath: join(dir, 'resources', 'app.asar.orig.bak'),
      portFile,
      statusPath,
      logPath: join(dir, 'relaunch.log')
    }), 'utf8');

    let lsListed = 0;
    let statCalls = 0;
    const result = await runRelaunchJob(jobPath, {
      env: {},
      settleMs: 0, pollMs: 0, gracefulTimeoutMs: 0, forceTimeoutMs: 0, verifyDelayMs: 0,
      sleep: async () => {},
      listPids: () => [],
      listInstallLsPids: () => { lsListed++; return [42]; },
      gracefulKill: () => {}, forceKill: () => {},
      spawnProcess: () => ({ pid: 7, on() {}, unref() {} }),
      isPidAlive: () => true,
      portWaitMs: 5000,
      statFile: () => (++statCalls >= 3 ? { mtimeMs: Date.now(), size: 60 } : null)
    });
    assert.equal(result.ok, true);
    assert.equal(lsListed, 0, 'no language_server kill without a legacy asar backup');
    const status = JSON.parse(readFileSync(statusPath, 'utf8'));
    assert.equal(status.stage, 'done');
    assert.equal(status.portVerified, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
