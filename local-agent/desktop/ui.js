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
for (const button of document.querySelectorAll('button:not(#vault button):not(#local-rules button)'))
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
// This panel uses dedicated local IPC. Paths never enter tools, ordinary status,
// the connected dashboard or an activity record.
const rulesPanel=el('local-rules');
let rulesRevision=null, editingRules=false, rulesBusy=false, ruleHookOn=false;
const ruleInputs=id=>[...el(id).querySelectorAll('input')];
function folderRows(choices,checked){
  const list=el('rule-folders');list.replaceChildren();
  for(const path of new Set([...choices,...checked])){
    const label=document.createElement('label'),box=document.createElement('input');
    box.type='checkbox';box.value=path;box.checked=checked.includes(path);
    const name=document.createElement('span');name.textContent=path;
    label.append(box,name);list.append(label);
  }
}
function dirtyRules(){
  editingRules=true;el('rule-save').disabled=false;
  text('rule-feedback','Not applied yet. Review your choices and apply blocks.');
}
const selectedValues=id=>ruleInputs(id).filter(box=>box.checked).map(box=>box.value);
async function rulesAction(op){
  if(rulesBusy||!window.localRules)return;
  rulesBusy=true;el('rule-options').disabled=el('rule-refresh').disabled=true;
  try{
    const request={op};
    if(op==='save')request.rules={revision:rulesRevision,folders:selectedValues('rule-folders'),commands:selectedValues('rule-commands')};
    const result=await window.localRules.invoke(request);
    if(!result||result.failed)throw Error();
    if(result.cancelled){text('rule-feedback','Cancelled. Saved blocks are unchanged.');return;}
    if(op!=='choose'){
      text('rule-current',result.project||'No additional project selected');
      el('rule-computer').disabled=!result.canComputer||!!result.computer;
      el('rule-project').disabled=result.canSelect===false;
      el('rule-clearProject').disabled=!result.project;
    }
    if(op==='computer'||op==='project'||op==='clearProject'){
      text('rule-feedback',(result.computer?'Computer reads enabled for Moderate mode.':result.project?'Read folder selected.':'Additional read access removed.')+
        (editingRules?' Your block edits are not saved yet.':''));
      return;
    }
    if(op==='choose'){
      folderRows(ruleInputs('rule-folders').map(x=>x.value),[...selectedValues('rule-folders'),...result.folders]);
      dirtyRules();return;
    }
    if(!Number.isSafeInteger(result.revision))throw Error();
    rulesRevision=result.revision;
    folderRows(result.choices,result.folders);
    for(const box of ruleInputs('rule-commands'))box.checked=result.commands.includes(box.value);
    el('rule-save').disabled=true;editingRules=false;
    text('rule-feedback',`Saved: ${result.folders.length} folders · ${result.commands.length} actions. `+
      (ruleHookOn?'Applies on the next hook request.':'Turn on the AGY hook to enforce.'));
  }catch{
    if(op==='computer'){text('rule-feedback','Check Moderate mode and detector readiness, then reload saved rules.');return;}
    if(op==='project'||op==='clearProject'){text('rule-feedback','Could not change the read folder. Select an owned project under Home, not a link, hidden or shared folder.');return;}
    rulesRevision=null;text('rule-feedback','Could not verify the rules. Reload and check your selection. Choose real folders, not links.');
  }finally{
    el('rule-options').disabled=rulesRevision===null;el('rule-refresh').disabled=false;rulesBusy=false;
  }
}
rulesPanel.ontoggle=()=>{if(rulesPanel.open&&!editingRules)void rulesAction('list');};
el('rule-options').onchange=dirtyRules;
for(const op of ['choose','save','refresh','computer','project','clearProject'])el('rule-'+op).onclick=()=>rulesAction(op==='refresh'?'list':op);
let modeView, previousScope;
function showMode(v) {
  modeView = v;
  const p = v.protection;
  const tool = el('mode-tool').value;
  const select = el('mode-choice');
  const duration = el('mode-duration');
  const disabled = !p || !v.port || v.busy || v.connection !== 'Online' || (v.sync && v.sync !== 'applied');
  el('mode-panel').hidden = !v.port;
  el('protection').disabled = select.disabled = el('mode-tool').disabled = duration.disabled = !!disabled;
  if (!p) {
    previousScope = null;
    text('mode-status','Waiting for a validated policy');
    text('mode-detail','');
    return;
  }
  const minimum = tool ? p.floors[tool] : p.minimum;
  const mode = tool ? p.tools[tool] : p.mode;
  const modes = ['normal','moderate','strict'];
  const title = m => m[0].toUpperCase()+m.slice(1);
  const scope = [v.workspace,v.device,p.revision,tool,mode,minimum].join('/');
  if (previousScope !== scope) {
    select.value = mode;
    duration.value = '';
    previousScope = scope;
  }
  for (const option of select.options)
    option.disabled = !!option.value && modes.indexOf(option.value) < modes.indexOf(minimum);
  duration.disabled = !!disabled || !select.value;
  text('mode-status', (v.acknowledged ? 'Active' : 'Pending') + ' · ' + title(mode));
  text('mode-detail', (tool ? names[tool] : 'Device') + ' · Minimum ' + title(minimum) +
    (p.nextExpiry ? ' · Next expiry ' + date(p.nextExpiry) : ''));
}
el('mode-tool').onchange = el('mode-choice').onchange = () => showMode(modeView);
el('protection').onclick = () => {
  const mode = el('mode-choice').value || null;
  window.agent.send('protection', {tool:el('mode-tool').value || null, mode,
    minutes:mode && el('mode-duration').value ? Number(el('mode-duration').value) : null});
};
window.agent.listen((v) => {
  for (const button of document.querySelectorAll('button:not(#vault button):not(#local-rules button)'))
    button.disabled = !!v.busy && button.id !== 'quit';
  showMode(v);
  el('agySettings').hidden = !v.hookState;
  const feedback={filtered:'Filtered results sent to AGY.',snapshot:'Checked file replacement sent to AGY.',
    allowed:'Allowed by the agent.',local:'Blocked by your local settings. Check the list below.',
    format:'Unsupported tool or extra command options.',metadata:'Could not clear the request details for sensitive data.',
    scope:'Outside the supported folder or command scope.',policy:'Blocked by a protection rule.',
    unavailable:'Could not finish inspection. Check agent health.',approval:'Approval required.'};
  el('last-check').hidden=!Object.hasOwn(feedback,v.lastAgyCheck);
  if(!el('last-check').hidden)text('last-check','Last AGY check: '+feedback[v.lastAgyCheck]);
  ruleHookOn=v.hookState==='on';
  rulesPanel.hidden=!v.localControls || !v.port || !window.localRules;
  const on = v.hookState === 'on', off = v.hookState === 'off', work = v.workMode === 'work';
  text('hookSummary', (on ? 'Hook configured' : off ? 'Hook OFF · AGY is not protected' : 'Check hook configuration') +
    (v.port ? '' : ' · Listener unavailable') + (v.protection ? ` · Policy: ${v.protection.tools.antigravity} (${v.sync})` : v.workMode ? (work ? ' · Work mode' : ' · Strict project mode') : ''));
  const toggle = el('hookToggle');
  toggle.textContent = on ? 'Turn hook OFF' : 'Turn hook ON';
  toggle.disabled = !!v.busy || (!on && (!off || !v.port));
  toggle.onclick = () => window.agent.send(on ? 'hookOff' : 'hookOn');
  const scope = el('scopeToggle');
  scope.hidden = !v.workMode;
  scope.disabled = !!v.busy || !v.port || !v.workMode;
  scope.textContent = work ? 'Use strict project mode' : 'Use work mode';
  scope.onclick = () => window.agent.send(work ? 'strictMode' : 'workMode');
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
