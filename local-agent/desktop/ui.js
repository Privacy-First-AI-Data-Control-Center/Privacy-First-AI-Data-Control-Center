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
for (const button of document.querySelectorAll('button'))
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
  for (const button of document.querySelectorAll('button'))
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
