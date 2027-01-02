import { fork, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { createServer } from '../../frontend/node_modules/vite/dist/node/index.js';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
const root = new URL('../../frontend/', import.meta.url).pathname;
const stack = process.argv.includes('--stack');
const api = stack
  ? 'http://127.0.0.1:8080/api/v1'
  : 'http://127.0.0.1:3309/api/v1';
const server = stack
  ? null
  : await createServer({
      root,
      envFile: false,
      server: {
        port: 5376,
        host: '127.0.0.1',
        proxy: {
          '/api': { target: 'http://127.0.0.1:3309', changeOrigin: true },
        },
      },
    });
await server?.listen();
let browser, page, worker, home;
const invoke = (action, data) =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('worker timeout')), 18000);
    worker.once('message', (reply) => {
      clearTimeout(timeout);
      if (reply.error) reject(Error(reply.error));
      else resolve(reply);
    });
    worker.send({ action, data });
  });
let stage = 'launch';
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/snap/bin/chromium',
    chromiumSandbox: true,
    env: {
      ...process.env,
      DBUS_SESSION_BUS_ADDRESS:
        process.env.BROWSER_BUS || process.env.DBUS_SESSION_BUS_ADDRESS,
    },
    headless: true,
    timeout: 18000,
  });
  page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(12000);
  page.on('response', (r) => {
    if (r.status() >= 400)
      console.log(
        'HTTP',
        r.status(),
        new URL(r.url()).pathname.split('/').slice(0, 4).join('/'),
      );
  });
  const post = async (path, data, token) => {
    const res = await fetch(api + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(data),
    });
    assert.ok(res.ok, 'HTTP ' + res.status);
    return res.json();
  };
  const hex = () => randomBytes(32).toString('hex');
  const proof = hex(),
    username = 'user' + hex().slice(0, 10),
    password = 'Ab2!' + hex().slice(0, 16);
  stage = 'signup';
  await post('/auth/register', {
    email: username + '@example.test',
    username,
    password,
    displayName: 'Synthetic',
  });
  const { accessToken } = await post('/auth/login', {
    userId: username,
    password,
  });
  const ws = await post('/workspace', { name: username }, accessToken);
  let reference,
    phrase,
    deviceName = 'Synthetic workstation';
  const bundle = process.env.PFAI_TEST_BUNDLE;
  if (bundle) {
    assert.ok(stack && process.env.PFAI_ISOLATED_BUS === 'yes');
    stage = 'packaged boot';
    home = mkdtempSync(join(tmpdir(), 'qa-'));
    symlinkSync('/bin/false', join(home,'gemini')); // Discovery only, never executed
    const env = {
      HOME: home,
      TMPDIR: home,
      PATH: home+':/usr/bin:/bin',
      XDG_RUNTIME_DIR: home,
      DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
    };
    const result = execFileSync(
      '/usr/bin/gnome-keyring-daemon',
      ['--unlock', '--components=secrets'],
      {
        env,
        input: 'synthetic',
        stdio: ['pipe', 'pipe', 'ignore'],
        timeout: 5000,
      },
    ).toString();
    for (const line of result.split('\n'))
      if (line.startsWith('GNOME_KEYRING_CONTROL='))
        env.GNOME_KEYRING_CONTROL = line.slice(line.indexOf('=') + 1);
    worker = fork('desktop/worker.mjs', [], {
      cwd: resolve(bundle),
      env,
      execPath: resolve(bundle, 'bin/node'),
      silent: true,
    });
    assert.equal((await invoke('boot')).connection, 'Not connected');
    stage = 'packaged QR';
    const view = await invoke('connect');
    assert.ok(view.pairing.qr.startsWith('data:image/png;base64,'));
    ({ phrase, deviceName } = view.pairing);
    const link = new URL((await invoke('browser')).link);
    assert.equal(link.origin, new URL(api).origin);
    reference = link.hash.slice(1);
  } else
    ({ reference, phrase } = await post('/pairing/start', {
      proofHash: createHash('sha256').update(proof).digest('hex'),
      installationId: randomUUID(),
      deviceName,
      platform: 'linux',
      agentVersion: '1.1.0',
    }));
  stage = 'login';
  await page.goto(
    (stack ? 'http://127.0.0.1:8080' : 'http://127.0.0.1:5376') +
      '/pair#' +
      reference,
  );
  await page.locator('input[type=text]').first().fill(username);
  await page.locator('input[type=password]').fill(password);
  await page.locator('button[type=submit]').click();
  stage = 'confirm';
  await page.getByText(phrase, { exact: true }).waitFor();
  assert.ok(!page.url().includes(reference));
  const button = page.getByRole('button', { name: 'Approve pairing' });
  assert.ok(await button.isDisabled());
  await page.getByRole('checkbox').first().check();
  await button.click();
  await page.getByText(/Pairing approved/i).waitFor();
  stage = 'redeem';
  if (worker) {
    const live = await invoke('tick');
    assert.equal(live.workspace, ws.id);
    assert.equal(live.connection, 'Online');
    stage = 'presence';
    const synced = await invoke('refresh');
    assert.equal(synced.sync, 'applied');
    const rows = await (
      await fetch(api + `/workspaces/${ws.id}/presence`, {
        headers: { Authorization: 'Bearer ' + accessToken },
      })
    ).json();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].version, synced.version);
    assert.equal(rows[0].tools.length, 6);
    assert.equal(rows[0].detector,true);
    stage='packaged activity setup';
    await invoke('preview',['gemini-cli']);
    await invoke('configure',['gemini-cli']);
    await post(`/workspaces/${ws.id}/policy`,{name:'Synthetic protected file', status:'ACTIVE',rules:[{ruleType:'EVENT_TYPE',condition:{toolNames:['Read'],filePatterns:['.env'],connectors:['gemini-cli']},effect:'BLOCK',position:0,enabled:true}]},accessToken);
    assert.equal((await invoke('refresh')).sync,'applied');
    assert.equal((await invoke('repair')).connection, 'Online');
    console.log(
      'PASS: packaged Linux worker QR generation, enrollment, heartbeat, six inventory entries, policy acknowledgement, keyring restore',
    );
  } else {
    const registration = await post('/pairing/redeem', { reference, proof });
    assert.equal(registration.workspaceId, ws.id);
    assert.ok(registration.agentCredential);
  }
  assert.ok(
    await page.evaluate(
      () =>
        ![...Object.keys(localStorage), ...Object.keys(sessionStorage)].some(
          (k) => /token/i.test(k),
        ),
    ),
  );
  stage = 'device';
  await page.getByText('View devices', { exact: true }).click();
  await page.getByText(deviceName, { exact: true }).first().waitFor();
  if(worker){
    stage='live dashboard';
    await page.getByRole('button',{name:'Open navigation menu'}).click();
    await page.getByRole('link',{name:'Overview',exact:true}).click();
    await page.getByText(/All activity/).first().waitFor();
    const hook=(phase,name,input,id)=>JSON.parse(execFileSync(resolve(bundle,'bin/node'),[resolve(bundle,'connected/bridge.mjs'),join(home,'.local/share/privacy-first-agent'),'gemini-cli',phase],{input:JSON.stringify({tool_name:name,tool_input:input,session_id:'qa',tool_use_id:id}),timeout:8500,stdio:['pipe','pipe','ignore']}));
    stage='allowed audit and completion';
    const input={file_path:'notes.txt',content:'Send mail to sample.user@example.com'};
    assert.equal(hook('pre','Write',input,'qa1').decision,'allow');
    hook('post','Write',input,'qa1');
    stage='sensitive path denial';
    assert.equal(hook('pre','Read',{file_path:'.env'},'qa2').decision,'deny');
    assert.equal(hook('pre','Read',{file_path:'README.md'},'qa3').decision,'allow');
    stage='live update';
    await page.getByText(/Model findings: [1-9].*EMAIL/i).first().waitFor({timeout:45000});
    await page.getByText(/Audit masks: [1-9]/).first().waitFor();
    await page.getByText(/Decision: BLOCK/).first().waitFor({timeout:25000});
    stage='stored activity';
    const list=await (await fetch(api+`/workspaces/${ws.id}/events`,{headers:{Authorization:'Bearer '+accessToken}})).json();
    assert.equal(list.meta.total,4);
    const fields=list.data.map(e=>Object.fromEntries(e.attributes.map(a=>[a.attributeKey,a.stringValue??a.numericValue??a.booleanValue])));
    assert.ok(fields.every(f=>f.modelStatus==='onnx'));
    assert.ok(fields.some(f=>f.pathClass==='ENV_FILE'&&f.enforcement==='deny_requested'));
    assert.ok(fields.some(f=>f.phase==='completed'&&f.auditMaskCount>0));
    assert.ok(!/sample.user|notes.txt|README.md/.test(JSON.stringify(list)+await page.locator('body').innerText()));
    console.log('PASS: 4 packaged bridge events, real ONNX, audit masks, synthetic .env denial, live dashboard and private API');
  }
  console.log(
    'PASS',
    browser.version(),
    '390x844: fragment, login, phrase, disabled until confirmed, approval, redemption, workspace, device visible',
  );
} catch (e) {
  console.log(
    'FAIL',
    stage,
    e.name,
    e.message
      .split('\n')[0]
      .replace(/[0-9a-f]{24,}/g, '[hidden]')
      .slice(0, 140),
  );
  process.exitCode = 1;
} finally {
  if (worker) {
    try {
      await invoke('disconnect');
    } finally {
      worker.disconnect();
    }
  }
  if (home) rmSync(home, { recursive: true, force: true });
  await browser?.close();
  await server?.close();
}