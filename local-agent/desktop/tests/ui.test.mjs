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
  update({...live,hookState:'off',workMode:'strict'});
  assert.equal(el('hookToggle')?.textContent,'Turn hook ON');
  el('hookToggle').click(); assert.equal(calls.at(-1)[0],'hookOn');
  el('scopeToggle').click();assert.equal(calls.at(-1)[0],'workMode');
  update({...live,hookState:'on',workMode:'work'});
  el('hookToggle').click();assert.equal(calls.at(-1)[0],'hookOff');
  el('scopeToggle').click();assert.equal(calls.at(-1)[0],'strictMode');
  update({...live,projectPilot:true,selective:true});
  assert.match(el('facts').textContent,/Selective masking/);
  update({...live,projectPilot:true});
  assert.match(el('facts').textContent,/AGY content checks/);
  update(live);
  assert.doesNotMatch(el('facts').textContent,/AGY content checks/);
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

test('local vault uses a separate bridge, clears inputs and expires or discards restored text', async (t) => {
  const source = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const { window } = new JSDOM(source('index.html'), { runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => window.close());
  const el = (id) => window.document.getElementById(id);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const calls = [], ordinary = [];
  let update, clear, timeout, pending, locked = false;
  window.agent = { listen: (fn) => (update = fn), send: (...args) => ordinary.push(args) };
  window.require = () => ({
    contextBridge: { exposeInMainWorld: (key, api) => { if (key !== 'agent') window[key] = api; } },
    ipcRenderer: {
      on(channel, fn) { if (channel === 'vault-clear') clear = fn; },
      async invoke(channel, command) {
        calls.push([channel, command.op]);
        if (command.op === 'restore') return pending || { text: '<b>synthetic</b>' };
        if (command.op === 'list' && locked) return { failed: true };
        if (command.op === 'list') return { items: [{ id: '123456abcdef', kind: 'AUTH_TOKEN', uses: 0, expiresAt: 1234 }] };
        return { id: '123456abcdef' };
      },
    },
  });
  window.eval(source('preload.cjs'));
  window.eval(source('ui.js'));
  update({ port: 1234, tools: [] });
  assert.ok(el('vault'));
  el('vault-panel').open = true;
  await new Promise((resolve) => window.setTimeout(resolve, 10));
  assert.match(el('vault-items').textContent, /123456abcdef/);
  assert.match(el('vault-items').textContent, /GitHub profile/);
  assert.match(el('vault-items').textContent, /OpenAI models/);
  locked = true;
  el('vault-refresh').click();
  await settle();
  assert.equal(el('vault-items').textContent, '');
  assert.ok(el('vault-controls').hidden);
  assert.ok(!el('vault-refresh').disabled);
  locked = false;
  el('vault-refresh').click();
  await settle();
  assert.ok(!el('vault-controls').hidden);
  assert.equal(el('vault-value').type, 'password');
  el('vault-value').value = 'synthetic-secret';
  el('vault-put').click();
  assert.equal(el('vault-value').value, '');
  await settle();
  assert.doesNotMatch(window.document.body.textContent, /synthetic-secret/);
  window.setTimeout = (fn, delay) => { if (delay === 30000) timeout = fn; };
  async function restore() {
    el('vault-text').value = 'masked document';
    el('vault-restore').click();
    await settle();
    assert.equal(el('vault-text').value, '');
  }
  const output = el('vault-output');
  await restore();
  assert.equal(output.textContent, '<b>synthetic</b>');
  assert.equal(output.children.length, 0);
  timeout();
  assert.equal(output.textContent, '');
  await restore();
  clear();
  assert.equal(output.textContent, '');
  let finish;
  pending = new Promise(resolve => (finish = resolve));
  await restore();
  clear();
  finish({ text: 'late' });
  await settle();
  assert.equal(output.textContent, '');
  assert.deepEqual(ordinary, []);
  assert.ok(calls.every(([channel]) => channel === 'vault'));
  assert.ok(calls.some(([, op]) => op === 'put'));
});
