import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildBrowserLaunchArgs,
  computeWindowGeometry,
  createGuiServer,
  hasValidToken,
  isSameOriginRequest,
  isValidHost
} from '../lib/gui-server.mjs';
import { pluginInstallDir } from '../lib/lifecycle.mjs';
import { createSettingsStore, sanitizeSettings } from '../lib/settings.mjs';
import { isAllowedFontPath } from '../lib/system-detect.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('sanitizeSettings accepts continuous lineHeight within [1.4, 2.3] and rejects out-of-range values', () => {
  assert.equal(sanitizeSettings({ lineHeight: 1.75 }).lineHeight, 1.75);
  assert.equal(sanitizeSettings({ lineHeight: 2.05 }).lineHeight, 2.05);
  assert.equal(sanitizeSettings({ lineHeight: 1.4 }).lineHeight, 1.4);
  assert.equal(sanitizeSettings({ lineHeight: 2.3 }).lineHeight, 2.3);
  assert.equal(sanitizeSettings({ lineHeight: 9.9 }).lineHeight, 1.85);
  assert.equal(sanitizeSettings({ lineHeight: 0.5 }).lineHeight, 1.85);
});

test('isAllowedFontPath strictly confines font serving to Windows font directories', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local', WINDIR: 'C:\\Windows' };
  assert.equal(isAllowedFontPath('C:\\Users\\Test\\AppData\\Local\\Microsoft\\Windows\\Fonts\\Vazirmatn-Regular.ttf', { env }), true);
  assert.equal(isAllowedFontPath('C:\\Windows\\Fonts\\tahoma.ttf', { env }), true);
  assert.equal(isAllowedFontPath('C:\\Windows\\Fonts\\..\\System32\\cmd.exe', { env }), false);
  assert.equal(isAllowedFontPath('C:\\Windows\\Fonts\\evil.dll', { env }), false);
  assert.equal(isAllowedFontPath('C:\\Temp\\Vazirmatn.ttf', { env }), false);
  assert.equal(isAllowedFontPath('', { env }), false);
});

test('GUI server host, origin, and token helpers enforce loopback security', () => {
  assert.equal(isValidHost('127.0.0.1:4567', 4567), true);
  assert.equal(isValidHost('localhost:4567', 4567), true);
  assert.equal(isValidHost('evil.example:4567', 4567), false);

  assert.equal(isSameOriginRequest({ headers: { origin: 'http://127.0.0.1:4567' } }, 4567), true);
  assert.equal(isSameOriginRequest({ headers: { origin: 'https://evil.com' } }, 4567), false);
  assert.equal(isSameOriginRequest({ headers: { 'sec-fetch-site': 'cross-site' } }, 4567), false);

  assert.equal(hasValidToken({ headers: { 'x-agy-rtl-token': 'abc123' } }, 'abc123'), true);
  assert.equal(hasValidToken({ headers: { 'x-agy-rtl-token': 'wrong!' } }, 'abc123'), false);
  assert.equal(hasValidToken({ headers: {} }, 'abc123', 'abc123'), true);
});

test('GUI server serves hardened HTML/assets, enforces auth, and executes dry-run/install/sync/uninstall in isolated home', async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'agy-rtl-gui-test-'));
  const gui = createGuiServer({
    sourceDir: repoRoot,
    home: fakeHome,
    skipSystemProbes: true,
    allowShutdown: false
  });
  const info = await gui.start(0);

  try {
    const rootRes = await fetch(info.url);
    assert.equal(rootRes.status, 200);
    assert.ok(rootRes.headers.get('content-security-policy')?.includes("default-src 'self'"));
    assert.equal(rootRes.headers.get('x-frame-options'), 'DENY');
    const html = await rootRes.text();
    assert.ok(html.includes('lang="fa"') && html.includes('dir="rtl"'));
    assert.ok(html.includes(`<meta name="agy-rtl-token" content="${info.token}">`));
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(html), 'GUI HTML must contain zero emojis');

    const appJs = readFileSync(join(repoRoot, 'src', 'gui', 'app.js'), 'utf8');
    assert.doesNotThrow(() => new Function(appJs), 'src/gui/app.js must be syntactically valid');

    const unauth = await fetch(`${info.url}api/state`);
    assert.equal(unauth.status, 403);

    const stateRes = await fetch(`${info.url}api/state`, {
      headers: { 'x-agy-rtl-token': info.token }
    });
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.plugin.installed, false);
    assert.equal(stateJson.fontFiles, undefined, 'internal fontFiles paths must not leak in /api/state');

    const badFontRes = await fetch(`${info.url}api/install-font`, {
      method: 'POST',
      headers: { 'x-agy-rtl-token': info.token, 'content-type': 'application/json' },
      body: JSON.stringify({ family: 'NotARealFont' })
    });
    assert.equal(badFontRes.status, 400);

    // Dry-run must make zero filesystem changes
    const dryRes = await fetch(`${info.url}api/action`, {
      method: 'POST',
      headers: { 'x-agy-rtl-token': info.token, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'dry-run', settings: { fontScale: 112, lineHeight: 1.95 } })
    });
    assert.equal(dryRes.status, 200);
    const dryJson = await dryRes.json();
    assert.equal(dryJson.ok, true);
    assert.equal(existsSync(pluginInstallDir(fakeHome)), false);

    // Install + sync
    const installRes = await fetch(`${info.url}api/action`, {
      method: 'POST',
      headers: { 'x-agy-rtl-token': info.token, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'install',
        configureShortcuts: false,
        settings: { fontScale: 115, lineHeight: 2.0, persianDigits: true }
      })
    });
    assert.equal(installRes.status, 200);
    const installJson = await installRes.json();
    assert.equal(installJson.ok, true);
    assert.equal(installJson.state.plugin.installed, true);
    assert.equal(existsSync(join(pluginInstallDir(fakeHome), 'plugin.json')), true);

    const stored = createSettingsStore(installJson.state.plugin.dataDir).get();
    assert.equal(stored.fontScale, 115);
    assert.equal(stored.lineHeight, 2.0);
    assert.equal(stored.persianDigits, true);

    const syncRes = await fetch(`${info.url}api/action`, {
      method: 'POST',
      headers: { 'x-agy-rtl-token': info.token, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'sync', settings: { fontScale: 105, lineHeight: 1.75 } })
    });
    assert.equal(syncRes.status, 200);
    assert.equal(createSettingsStore(installJson.state.plugin.dataDir).get().lineHeight, 1.75);

    // Uninstall
    const uninstallRes = await fetch(`${info.url}api/action`, {
      method: 'POST',
      headers: { 'x-agy-rtl-token': info.token, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'uninstall' })
    });
    assert.equal(uninstallRes.status, 200);
    const uninstallJson = await uninstallRes.json();
    assert.equal(uninstallJson.state.plugin.installed, false);
    assert.equal(existsSync(pluginInstallDir(fakeHome)), false);
  } finally {
    await gui.close();
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('computeWindowGeometry and buildBrowserLaunchArgs keep window centered inside work area', () => {
  const geom = computeWindowGeometry({ x: 0, y: 0, width: 1920, height: 1040 });
  assert.ok(geom.width >= 960 && geom.width <= 1280);
  assert.ok(geom.height >= 660 && geom.height <= 860);
  assert.ok(geom.x >= 0 && geom.y >= 0);

  const small = computeWindowGeometry({ x: 0, y: 0, width: 800, height: 600 });
  assert.ok(small.width <= 800 && small.height <= 600);

  const args = buildBrowserLaunchArgs('http://127.0.0.1:9999/', 'C:\\tmp\\prof', geom);
  assert.ok(args.includes('--app=http://127.0.0.1:9999/'));
  assert.ok(args.includes('--user-data-dir=C:\\tmp\\prof'));
  assert.ok(args.includes('--force-dark-mode'));
});
