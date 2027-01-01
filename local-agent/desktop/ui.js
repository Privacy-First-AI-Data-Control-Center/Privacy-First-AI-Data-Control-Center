const el = (id) => document.getElementById(id);
const text = (id, value) => {
  el(id).textContent = value || '';
};
const date = (value) => (value ? new Date(value).toLocaleString() : 'Not yet');
const names = {
  'claude-code': 'Claude Code',
  'gemini-cli': 'Gemini CLI',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  codex: 'Codex CLI',
  hermes: 'Hermes Agent',
};
const selected = new Set();
let currentQR;
for (const button of document.querySelectorAll('button:not(#vault button)'))
  button.onclick = () => {
    const action = button.id;
    if (action === 'manual') {
      window.agent.send(action, el('code').value.trim());
      el('code').value = '';
    } else window.agent.send(action, [...selected]);
  };
el('login').onchange = () => window.agent.send('login', el('login').checked);
function tools(v) {
  el('tools').replaceChildren();
  for (const t of v.tools) {
    const row = document.createElement('label'),
      box = document.createElement('input'),
      name = document.createElement('span'),
      info = document.createElement('small');
    const unsupported = ['missing', 'unsupported'].includes(t.state);
    if (unsupported) selected.delete(t.id);
    box.type = 'checkbox';
    box.checked = selected.has(t.id);
    box.disabled = unsupported || v.busy;
    box.onchange = () => {
      if (box.checked) selected.add(t.id);
      else selected.delete(t.id);
      el('configure').hidden = el('changes').hidden = true;
    };
    name.textContent = names[t.id] + (t.version ? ' ' + t.version : '') + ' · ' + t.state;
    info.textContent =
      'Scope: ' +
      t.scope +
      ' · Last event: ' +
      date(t.lastEvent) +
      (t.state === 'verified'
        ? ' · Client enforcement verified'
        : t.state === 'unsupported'
          ? ' · No supported adapter'
          : ' · Enforcement unverified');
    name.append(info);
    row.append(box, name);
    el('tools').append(row);
  }
}
window.agent.listen((v) => {
  for (const button of document.querySelectorAll('button:not(#vault button)'))
    button.disabled = !!v.busy && button.id !== 'quit';
  text('version', v.agentVersion);
  text('origin', v.origin);
  text('status', v.busy ? 'Working…' : v.connection);
  for (const id of ['error', 'message']) {
    el(id).hidden = !v[id];
    text(id, v[id]);
  }
  el('login').checked = !!v.login;
  el('login').disabled = !!v.busy;
  el('welcome').hidden = v.connection !== 'Not connected' || !!v.pairing;
  el('pair').hidden = !v.pairing;
  if (v.pairing) {
    const { qr, phrase, deviceName, expiresAt } = v.pairing;
    if (qr !== currentQR) el('qr').src = qr;
    currentQR = qr;
    text('name', deviceName);
    text('phrase', phrase);
    text('expires', 'Expires ' + date(expiresAt));
  } else {
    currentQR = null;
    el('qr').removeAttribute('src');
    text('phrase', '');
  }
  el('dashboard').hidden = !v.workspace;
  el('vault').hidden = !v.port;
  if (!v.port) {
    clearVault();
    el('vault-panel').open = false;
    el('vault-items').replaceChildren();
    el('vault-controls').hidden = true;
  }
  el('setup').hidden = !v.port;
  el('refresh').hidden = !v.port;
  el('disconnect').hidden = v.connection === 'Not connected';
  if (!v.workspace) selected.clear();
  else {
    text('workspace', `Workspace ${v.workspace} · Device ${v.device}`);
    el('facts').replaceChildren();
    for (const [label, value] of Object.entries({
      'Local listener': v.port ? '127.0.0.1:' + v.port : 'Stopped',
      Heartbeat: date(v.lastContact),
      'Policy sync': date(v.lastSync),
      'Policy version': (v.version || 'None') + ' · ' + v.sync,
      'Queued events':
        v.backlog == null ? 'Unavailable' : v.backlog + ' pending · ' + v.failed + ' failed',
      'Antigravity': v.port && v.projectPilot ? (v.selective?'Selective masking · verify client rewrites':'AGY content checks · pilot, not isolated') : 'Standard hook policy',
      'Advanced detector': v.detector ? 'Available' : 'Not active (no ONNX)',
    })) {
      const dt = document.createElement('dt'),
        dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = value;
      el('facts').append(dt, dd);
    }
  }
  tools(v);
  el('configure').hidden = el('changes').hidden = !v.preview;
  text('changes', v.preview);
});

const panel = el('vault-panel');
const controls = el('vault-controls');
const output = el('vault-output');
let clearTimer, vaultEpoch = 0;
function clearVault() {
  vaultEpoch++;
  clearTimeout(clearTimer);
  output.hidden = true;
  output.textContent = '';
  el('vault-value').value = '';
  el('vault-text').value = '';
}
function inventory(items) {
  const list = el('vault-items');
  list.replaceChildren();
  if (!items.length) list.textContent = 'No references yet.';
  for (const { id, kind, expiresAt, uses } of items) {
    const row = document.createElement('article');
    const heading = document.createElement('div');
    heading.textContent = `${id} · ${kind} · ${uses} uses · Expires ${date(expiresAt)}`;
    row.append(heading);
    const action = (label, op, service) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = () => manage({ op, id, service });
      row.append(button);
    };
    action('Copy reference', 'copy');
    if (kind === 'SECRET_KEY' || kind === 'AUTH_TOKEN') {
      action('GitHub profile…', 'request', 'github-profile');
      action('OpenAI models…', 'request', 'openai-models');
    }
    action('Revoke…', 'revoke');
    action('Delete…', 'remove');
    list.append(row);
  }
}
async function manage(command) {
  if (controls.disabled) return;
  clearVault();
  const epoch = vaultEpoch;
  const active = () => epoch === vaultEpoch && panel.open && !document.hidden && !el('vault').hidden;
  const status = (message) => text('vault-status', message);
  function unavailable(result) {
    controls.hidden = true;
    el('vault-items').replaceChildren();
    const reason = result.off ? 'Local vault is off.' : 'Vault unavailable. Unlock storage and refresh.';
    status([el('vault-status').textContent, reason].filter(Boolean).join(' '));
  }
  controls.disabled = el('vault-refresh').disabled = true;
  status('');
  try {
    const result = await window.localVault.invoke(command);
    if (!active()) return;
    if (result.cancelled) return status('Cancelled.');
    if (result.off || (result.failed && command.op === 'list')) return unavailable(result);
    if (result.failed) throw Error();
    if (command.op === 'restore') {
      output.textContent = result.text;
      output.hidden = false;
      clearTimer = setTimeout(clearVault, 30000);
      return;
    }
    if (command.op === 'copy') return status('Reference copied.');
    if (result.id) status(`Saved as ${result.id}.`);
    if (result.status) status(`HTTP ${result.status}`);
    if (result.ok) status('Reference updated.');
    const data = command.op === 'list' ? result : await window.localVault.invoke({ op: 'list' });
    if (!active()) return;
    if (!Array.isArray(data.items)) return unavailable(data);
    inventory(data.items);
    controls.hidden = false;
  } catch {
    if (active()) status('Vault operation failed. Refresh and try again.');
  } finally {
    controls.disabled = el('vault-refresh').disabled = false;
  }
}
el('vault-refresh').onclick = () => manage({ op: 'list' });
el('vault-put').onclick = () => manage({ op: 'put', value: el('vault-value').value });
el('vault-restore').onclick = () => manage({ op: 'restore', text: el('vault-text').value });
el('vault-clear').onclick = clearVault;
panel.ontoggle = () => panel.open ? manage({ op: 'list' }) : clearVault();
window.localVault?.onClear(clearVault);
window.addEventListener('pagehide', clearVault);
document.addEventListener('visibilitychange', () => { if (document.hidden) clearVault(); });
