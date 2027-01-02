// Only this desktop process holds the listener token. IPC keys expire on restart.
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { atomic, state, owned, read, requireState } from './config.mjs';
import { catalog, detect } from './inventory.mjs';
import { pipe, proof, random, send } from './protocol.mjs';
const file = state && join(state, 'hook-session.json');
let session;
const activity = new Map();
export function active({ port, webhook }) {
  return !!session && session.auth.port === port && session.auth.webhook === webhook;
}
export function tested(id, success) {
  const lastEvent = activity.get(id)?.lastEvent ?? null;
  activity.set(id, { lastEvent, state: success ? (lastEvent ? 'monitoring' : 'configured') : 'broken' });
}
export function health(id) {
  return activity.get(id);
}
export function clear() {
  activity.clear();
}
export function deactivate() {
  if (!session) return;
  const { server, info } = session;
  session = null;
  server.close();
  if (read(file) === info) atomic(file, null, info);
}
async function handle(socket, current) {
  socket.on('error', () => {});
  socket.setTimeout(6500, () => socket.destroy());
  try {
    const [chunk] = await once(socket, 'data');
    const nonce = chunk.toString();
    if (!/^[a-f0-9]{64}$/.test(nonce)) throw Error();
    socket.write(proof(current.key, 'server:' + nonce));
    let raw = '';
    socket.setEncoding('utf8');
    while (!raw.endsWith('\n')) {
      raw += (await once(socket, 'data'))[0];
      if (raw.length > 1100000) throw Error();
    }
    raw = raw.slice(0, -1);
    const message = raw.slice(64);
    if (current !== session || raw.slice(0, 64) !== proof(current.key, 'request:' + nonce + message))
      throw Error();
    const { id, data, post, probe, detailed } = JSON.parse(message);
    if (!Object.hasOwn(catalog, id) || !catalog[id].file || !owned(id)) throw Error();
    try {
      if (id === 'codex' && detect(id).state !== 'detected') throw Error();
      if(id==='antigravity'&&!post&&data?.toolCall?.name==='read_file')socket.setTimeout(47000);
      const result = await send(id, data, current.auth, post === true);
      if (session !== current) throw Error();
      if (!probe) activity.set(id, { lastEvent: new Date().toISOString(), state: 'monitoring' });
      // Keep the legacy probe and older bridges on the original wire contract.
      const legacy = detailed !== true || probe || post;
      const wire = legacy && typeof result === 'string' && result.startsWith('block:') ? 'block' : result;
      socket.end(typeof wire === 'string' ? wire : JSON.stringify(wire));
    } catch {
      if (session === current)
        activity.set(id, { lastEvent: activity.get(id)?.lastEvent ?? null, state: 'broken' });
      socket.end('failed');
    }
  } catch {
    socket.destroy();
  }
}
export async function activate({ port, webhook }) {
  requireState();
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    typeof webhook !== 'string' ||
    !/^\S{16,512}$/.test(webhook)
  )
    throw Error('Invalid listener configuration');
  if (session?.auth.port === port && session.auth.webhook === webhook && read(file) === session.info)
    return;
  deactivate();
  const name = random(),
    key = random(),
    info = JSON.stringify({ name, key });
  const server = createServer((socket) => handle(socket, current));
  const current = { server, info, key, auth: { port, webhook } };
  server.maxConnections = 64;
  try {
    server.listen(pipe(name));
    await once(server, 'listening');
    server.unref();
    atomic(file, info);
    session = current;
  } catch {
    server.close();
    throw Error('Cannot start local hook session');
  }
}