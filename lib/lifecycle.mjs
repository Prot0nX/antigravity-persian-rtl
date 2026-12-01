import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { configureShortcuts } from './launcher.mjs';

export const PLUGIN_ID = 'antigravity-persian-rtl';

const INSTALL_ENTRIES = [
  'plugin.json',
  'package.json',
  'README.md',
  'LICENSE',
  'assets',
  'lib',
  'sidecars',
  'scripts'
];

export function pluginInstallDir(home = homedir()) {
  return join(home, '.gemini', 'config', 'plugins', PLUGIN_ID);
}

export function assertSupportedNode(versions = process.versions) {
  const [major, minor] = String(versions.node || '0.0').split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw new Error(`Node.js 22.13+ required (found v${versions.node})`);
  }
}

function checkLegacyAsarBackup({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  if (platform !== 'win32') return false;
  const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  const bak = join(local, 'Programs', 'antigravity', 'resources', 'app.asar.orig.bak');
  return existsSync(bak);
}

export function installPlugin({
  sourceDir,
  home = homedir(),
  platform = process.platform,
  env = process.env,
  configureWinShortcuts = true
} = {}) {
  assertSupportedNode();
  const src = resolve(sourceDir);
  if (!existsSync(join(src, 'plugin.json'))) {
    throw new Error(`plugin.json not found in ${src}`);
  }
  const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
  const dest = pluginInstallDir(home);
  const staging = join(dirname(dest), `.${PLUGIN_ID}.staging`);

  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });

  for (const entry of INSTALL_ENTRIES) {
    const from = join(src, entry);
    if (existsSync(from)) {
      cpSync(from, join(staging, entry), { recursive: true, force: true });
    }
  }

  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(staging, dest, { recursive: true, force: true });
  rmSync(staging, { recursive: true, force: true });

  const shortcuts = configureWinShortcuts && platform === 'win32'
    ? configureShortcuts({ platform, env, home })
    : { updated: 0, skippedPowertools: 0, removedLegacy: 0 };

  return {
    pluginId: PLUGIN_ID,
    version: pkg.version || '3.0.0',
    installDir: dest,
    shortcuts,
    legacyAsarPatched: checkLegacyAsarBackup({ platform, env, home })
  };
}

export function uninstallPlugin({ home = homedir() } = {}) {
  const dest = pluginInstallDir(home);
  const existed = existsSync(dest);
  if (existed) {
    rmSync(dest, { recursive: true, force: true });
  }
  return { pluginId: PLUGIN_ID, installDir: dest, removed: existed };
}
