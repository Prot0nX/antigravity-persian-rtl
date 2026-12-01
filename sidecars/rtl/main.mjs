import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCdpHost } from '../../lib/cdp-host.mjs';
import { hasLegacyAsarBackup, manualLaunchCommand, readRelaunchStatus, scheduleRelaunchWithDebugPort } from '../../lib/launcher.mjs';
import { createSettingsStore, dataDirPath } from '../../lib/settings.mjs';
import { startSidecarWebUi } from '../../lib/sidecar-ui.mjs';

const pluginDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8'));
const version = pkg.version || '3.0.0';

const dataDir = dataDirPath();
const settingsStore = createSettingsStore(dataDir);
const cdpHost = startCdpHost({ pluginDir, settingsStore, version });

const webUi = await startSidecarWebUi({
  version,
  getStatus: async () => ({
    version,
    health: cdpHost.health(),
    settings: settingsStore.get(),
    manualCommand: manualLaunchCommand(),
    legacyAsarPatched: hasLegacyAsarBackup(),
    relaunchStatus: readRelaunchStatus(dataDir)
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
  onRelaunch: async () => scheduleRelaunchWithDebugPort({ pluginDir, dataDir })
}).catch(() => ({ port: 0, close: async () => {} }));

let exiting = false;
const shutdown = async () => {
  if (exiting) return;
  exiting = true;
  await cdpHost.stop().catch(() => {});
  await webUi.close().catch(() => {});
  process.exit(0);
};

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { void shutdown(); });
}
