// Child command: never evaluate stdin, print server responses or expose credentials.
import { connect } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { bounded, output, pipe, proof, random } from './protocol.mjs';
const [state, id, phase] = process.argv.slice(2);
let result = 'failed',
  socket;
try {
  const data = JSON.parse(await bounded(process.stdin));
  const { name, key } = JSON.parse(readFileSync(join(state, 'hook-session.json'), 'utf8'));
  if (![name, key].every((value) => /^[a-f0-9]{64}$/.test(value))) throw Error();
  socket = connect({ path: pipe(name), signal: AbortSignal.timeout(6000) });
  socket.on('error', () => {});
  const nonce = random();
  socket.write(nonce);
  const [answer] = await once(socket, 'data');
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
    probe: phase === 'probe',
    post: phase === 'post',
    data: {
      tool_name,
      tool_input,
      toolCall,
      cwd,
      session_id,
      conversation_id,
      conversationId,
      tool_use_id,
    },
  });
  socket.write(proof(key, 'request:' + nonce + message) + message + '\n');
  result = await bounded(socket, 64);
} catch {
} finally {
  socket?.destroy();
}
process.stdout.write(
  JSON.stringify(phase === 'probe' ? { result } : phase === 'post' ? {} : output(id, result)) + '\n',
);
