import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installPlugin } from '../lib/lifecycle.mjs';

const args = process.argv.slice(2);
const homeIdx = args.indexOf('--home');
const home = homeIdx >= 0 && args[homeIdx + 1] ? args[homeIdx + 1] : undefined;
const noShortcuts = args.includes('--no-shortcuts');
const sourceDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

try {
  const result = installPlugin({
    sourceDir,
    home,
    configureWinShortcuts: !noShortcuts
  });
  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Installed ${result.pluginId} v${result.version}`);
    console.log(`Plugin directory: ${result.installDir}`);
    if (result.shortcuts) {
      console.log(
        `Shortcuts: updated=${result.shortcuts.updated || 0}, ` +
        `skippedPowertools=${result.shortcuts.skippedPowertools || 0}, ` +
        `removedLegacy=${result.shortcuts.removedLegacy || 0}`
      );
    }
    if (result.legacyAsarPatched) {
      console.log('Notice: Legacy app.asar.orig.bak detected. Antigravity will use the native plugin automatically on next update or after running Uninstall-RTL.bat / restore.');
    }
  }
} catch (err) {
  console.error('Install failed:', err.message);
  process.exitCode = 1;
}
