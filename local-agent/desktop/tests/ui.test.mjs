import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { JSDOM } from 'jsdom';
test('wizard exposes only consented actions; status never inserts markup', async (t) => {
  const html = new URL('../index.html', import.meta.url);
  assert.ok(existsSync(html), 'wizard document');
  const dom = new JSDOM(readFileSync(html, 'utf8'), { runScripts: 'outside-only' });
  const { window } = dom;
  t.after(() => window.close());
  const calls = [];
  let update;
  window.agent = { send: (...args) => calls.push(args), listen: (cb) => (update = cb) };
  window.eval(readFileSync(new URL('../ui.js', import.meta.url), 'utf8'));
  const el = (id) => window.document.getElementById(id);
  const state = {
    agentVersion: '1.1.0',
    origin: 'https://app.example',
    connection: 'Not connected',
    tools: [],
  };
  update(state);
  el('connect').click();
  assert.equal(calls.at(-1)[0], 'connect');
  update({
    ...state,
    pairing: {
      deviceName: 'PC',
      qr: 'data:image/png;base64,AQ==',
      phrase: '<b>safe</b>',
      expiresAt: new Date().toISOString(),
    },
  });
  assert.equal(el('phrase').textContent, '<b>safe</b>');
  assert.equal(el('phrase').children.length, 0);
  el('browser').click();
  assert.equal(calls.at(-1)[0], 'browser');
  const live = {
    ...state,
    connection: 'Online',
    port: 43127,
    workspace: 7,
    device: '23',
    tools: [{ id: 'codex', state: 'detected', version: '1.2.3', scope: 'none' }],
  };
  update(live);
  assert.ok(el('configure').hidden || el('configure').disabled);
  el('tools').querySelector('input').click();
  el('preview').click();
  assert.equal(calls.at(-1)[0], 'preview');
  update({ ...live, preview: 'Safe change' });
  el('configure').click();
  assert.equal(calls.at(-1)[0], 'configure');
  assert.equal(calls.at(-1)[1][0], 'codex');
  update({ ...live, busy: true });
  assert.ok(el('preview').disabled);
});
