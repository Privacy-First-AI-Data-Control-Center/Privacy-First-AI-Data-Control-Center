// Linux-only transport. A reference identifies an item; it is NOT permission.
// The host must display and approve each operation, recheck alive before use,
// and return only the status. No socket is created by importing this module.
'use strict';
const { createServer } = require('node:net');
const { join } = require('node:path');
const { lstatSync, realpathSync, chmodSync } = require('node:fs');

function listen(dir, approveAndUse) {
  const info = lstatSync(dir);
  if (process.platform !== 'linux' || typeof approveAndUse !== 'function' ||
      realpathSync(dir) !== dir || !info.isDirectory() || (info.mode & 0o077) ||
      info.uid !== process.getuid()) throw Error('Private runtime directory required');
  const file = join(dir, 'pf-use.sock');
  if (Buffer.byteLength(file) > 107) throw Error('Socket path too long');
  let busy = false;
  const server = createServer(socket => {
    let data = '', done = false;
    const expires = Date.now() + 30000;
    const timer = setTimeout(() => socket.destroy(), 30000);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => clearTimeout(timer));
    const alive = () => server.listening && !socket.destroyed && !socket.readableEnded &&
      !socket.writableEnded && Date.now() < expires;
    socket.on('data', async chunk => {
      if (done) return socket.destroy();
      data += chunk.toString('latin1');
      if (data.length < 64 && !data.includes('\n')) return;
      done = true;
      const match = /^(github-profile|openai-models|custom) ([a-f0-9]{12})\n$/.exec(data);
      if (!match || busy || !alive()) return socket.end('DENY\n');
      busy = true;
      try {
        const status = await approveAndUse({ service: match[1], id: match[2] }, alive);
        if (alive() && Number.isInteger(status) && status >= 100 && status <= 599)
          return socket.end(`HTTP ${status}\n`);
      } catch { /* no exception details across IPC */ }
      finally { busy = false; }
      if (alive()) socket.end('DENY\n');
    });
  });
  server.maxConnections = 4;
  server.once('listening', () => {
    try { chmodSync(file, 0o600); } catch { server.close(); }
  });
  return server.listen(file);
}
module.exports = { listen };
