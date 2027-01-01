import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Controller } from './core.mjs';
import platform from './platform.cjs';

process.umask(0o077);
const dir =
  process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA, 'PrivacyFirstAgent', 'state')
    : join(homedir(), '.local', 'share', 'privacy-first-agent');
mkdirSync(dir, { recursive: true, mode: 0o700 });
process.env.PFAI_STATE_DIR = dir;
const http = globalThis.fetch;
globalThis.fetch = (url, options) => http(url, { ...options, redirect: 'error' });
const tools = await import('../connected/tools.mjs');
const store = platform.openStore(dir);
let app;
async function handle({ action, data }) {
  if (!app && action === 'disconnect') {
    await tools.disconnect();
    store.clear();
    return { error: '' };
  }
  if (!app) {
    const { origin } = JSON.parse(
      readFileSync(new URL('./release-config.json', import.meta.url), 'utf8'),
    );
    app = new Controller({ origin, store, dir, tools });
  }
  if (action === 'browser') return { link: app.pairing.link() };
  return app.act(action, data);
}
let queue = Promise.resolve();
process.on('message', (request) => {
  queue = queue
    .then(async () => {
      if (request.action !== 'vault') return handle(request);
      try {
        return { vault: app ? await app.vault(request.data) : { off: true } };
      } catch {
        return { vault: { failed: true } };
      }
    })
    .catch(() => ({
      connection: 'Stopped',
      tools: [],
      error: 'Check the release configuration, OS keyring and hook permissions. Retry Repair.',
    }))
    .then((reply) => {
      if (process.connected) process.send(reply);
    });
});
process.once('disconnect', async () => {
  setTimeout(() => process.exit(1), 5000).unref();
  await queue;
  await app?.stop();
  process.exit(0);
});
