// Child command: never evaluate stdin, print server responses or expose credentials.
import { connect } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { bounded, output, pipe, proof, random } from './protocol.mjs';
const [state, id, phase] = process.argv.slice(2);
let result = 'failed',
  socket,
  data;
try {
  data = JSON.parse(await bounded(process.stdin));
  const { name, key } = JSON.parse(readFileSync(join(state, 'hook-session.json'), 'utf8'));
  if (![name, key].every((value) => /^[a-f0-9]{64}$/.test(value))) throw Error();
  socket = connect({ path: pipe(name), signal: AbortSignal.timeout(id==='antigravity' && phase===undefined && data?.toolCall?.name==='read_file' ? 48000 : 6000) });
  socket.on('error', () => {});
  const nonce = random();
  socket.write(nonce);
  // EOF before the challenge response must settle top-level await (Node exits 13 otherwise).
  const [answer] = await Promise.race([
    once(socket, 'data'),
    once(socket, 'close').then(() => {
      throw Error();
    }),
  ]);
  // Do not send tool arguments to a stale/replaced endpoint.
  if (answer.toString() !== proof(key, 'server:' + nonce)) throw Error();
  const {
    tool_name,
    tool_input,
    toolCall,
    cwd,
    session_id,
    conversation_id,
    conversationId,
    tool_use_id,
  } = data;
  const message = JSON.stringify({
    id,
    ...(id === 'antigravity' && phase === undefined ? { detailed: true } : {}),
    probe: phase === 'probe',
    post: phase === 'post',
    data: {
      tool_name,
      tool_input,
      toolCall,
      hookEventName: data.hookEventName,
      cwd,
      session_id,
      conversation_id,
      conversationId,
      tool_use_id,
    },
  });
  socket.write(proof(key, 'request:' + nonce + message) + message + '\n');
  const native = id === 'antigravity' && phase === undefined;
  const reply = await bounded(socket, native ? 1048576 : 64);
  if (reply.startsWith('{')) {
    if (!native) throw Error();
    result = JSON.parse(reply);
  } else result = reply;
} catch {
} finally {
  socket?.destroy();
}
const response = phase === 'probe' ? { result } : phase === 'post' ? {} : output(id, result, data);
process.stdout.write(JSON.stringify(response) + '\n');