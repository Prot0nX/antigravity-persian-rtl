import { assertSupportedNode } from '../lib/lifecycle.mjs';
import { createGuiServer, openDesktopWindow } from '../lib/gui-server.mjs';

export function parseGuiCli(argv = process.argv.slice(2)) {
  const out = { port: 0, noOpen: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--no-open') {
      out.noOpen = true;
    } else if (argv[i] === '--port' && argv[i + 1]) {
      out.port = Number(argv[i + 1]) || 0;
      i++;
    }
  }
  return out;
}

assertSupportedNode();
const cli = parseGuiCli();
const gui = createGuiServer();

gui.start(cli.port).then((info) => {
  console.log(`Antigravity Persian RTL GUI running at ${info.url}`);
  if (!cli.noOpen) {
    openDesktopWindow(info.url, () => {
      gui.close().then(() => { process.exit(0); });
    });
  }
}).catch((err) => {
  console.error('GUI failed to start:', err?.message || err);
  process.exit(1);
});
