import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCdpHost } from '../../lib/cdp-host.mjs';
import { createRecoveryGuardian } from '../../lib/guardian.mjs';
import { hasLegacyAsarBackup, manualLaunchCommand, powertoolsState, readRelaunchStatus, scheduleRelaunchWithDebugPort } from '../../lib/launcher.mjs';
import { createSettingsStore, dataDirPath } from '../../lib/settings.mjs';
import { startSidecarWebUi } from '../../lib/sidecar-ui.mjs';

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8'));
const version = pkg.version || '3.1.0';

const dataDir = dataDirPath();
const settingsStore = createSettingsStore(dataDir);

const logPath = join(dataDir, 'guardian.log');
const log = (msg) => {
  try {
    mkdirSync(dataDir, { recursive: true });
    if ((statSync(logPath, { throwIfNoEntry: false })?.size || 0) > 256 * 1024) writeFileSync(logPath, '', 'utf8');
    appendFileSync(logPath, `${new Date().toISOString()} ${msg}\n`, 'utf8');
  } catch {}
};

// config.json is large; the panel polls status every few seconds, so cache this lookup.
let ptCache = { at: 0, value: { installed: false, enabled: false } };
const cachedPowertools = () => {
  if (Date.now() - ptCache.at > 30_000) ptCache = { at: Date.now(), value: powertoolsState() };
  return ptCache.value;
};

// Keeps RTL alive across Antigravity updates: repairs shortcuts and restores the
// debug port when an update relaunched the app without it.
const guardian = createRecoveryGuardian({
  dataDir,
  pluginDir,
  getSettings: () => settingsStore.get(),
  getPowertools: cachedPowertools,
  log
});
guardian.start();

const cdpHost = startCdpHost({
  pluginDir,
  settingsStore,
  version,
  keepAlive: true,
  onDebugPortReady: () => guardian.onDebugPortReady(),
  onDebugPortMissing: (info) => guardian.onDebugPortMissing(info)
});

const webUi = await startSidecarWebUi({
  version,
  getStatus: async () => ({
    version,
    health: cdpHost.health(),
    settings: settingsStore.get(),
    manualCommand: manualLaunchCommand(),
    legacyAsarPatched: hasLegacyAsarBackup(),
    relaunchStatus: readRelaunchStatus(dataDir),
    guardian: guardian.status(),
    powertools: cachedPowertools()
  }),
  onSetSettings: async (patch) => {
    const next = settingsStore.set(patch);
    await cdpHost.pushSettings(next);
    return next;
  },
  onResetSettings: async () => {
    const next = settingsStore.reset();
    await cdpHost.pushSettings(next);
    return next;
  },
  onRescan: async () => {
    await cdpHost.rescanAll();
  },
  onRelaunch: async () => {
    // Repair shortcuts first (async) so the next manual start keeps the debug port too.
    await guardian.healOnce().catch(() => {});
    return scheduleRelaunchWithDebugPort({ pluginDir, dataDir, skipShortcuts: true });
  }
}).catch(() => ({ port: 0, close: async () => {} }));

let exiting = false;
const shutdown = async () => {
  if (exiting) return;
  exiting = true;
  guardian.stop();
  await cdpHost.stop().catch(() => {});
  await webUi.close().catch(() => {});
  process.exit(0);
};

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { void shutdown(); });
}
