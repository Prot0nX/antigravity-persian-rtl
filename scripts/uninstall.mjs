import { uninstallPlugin } from '../lib/lifecycle.mjs';

const args = process.argv.slice(2);
const homeIdx = args.indexOf('--home');
const home = homeIdx >= 0 && args[homeIdx + 1] ? args[homeIdx + 1] : undefined;

try {
  const result = uninstallPlugin({ home });
  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(result.removed
      ? `Removed plugin from ${result.installDir}`
      : `Plugin was not installed at ${result.installDir}`);
  }
} catch (err) {
  console.error('Uninstall failed:', err.message);
  process.exitCode = 1;
}
