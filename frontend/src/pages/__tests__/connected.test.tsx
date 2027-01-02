import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../../App';
import { tokenStorage } from '../../lib/api';

const reference = 'a'.repeat(64);
const future = () => new Date(Date.now() + 60000).toISOString();
function setup(path: string, responses: Record<string, unknown> = {}, role = 'OWNER') {
  history.replaceState(null, '', path);
  const routes: Record<string, unknown> = {
    '/auth/login': {
      accessToken: 'synthetic-jwt',
      refreshToken: 'synthetic-refresh',
      user: { id: 1, username: 'fixture' },
    },
    '/user/me/workspaces': [{ id: 5, name: 'Test team', myRole: role }],
    '/health': { status: 'ok' },
    ...responses,
  };
  const fetcher = vi.fn(async (url: string, _options: RequestInit) => {
    const route = url.replace('/api/v1', '');
    if (!(route in routes)) return Response.json({}, { status: 404 });
    return Response.json(routes[route]);
  });
  vi.stubGlobal('fetch', fetcher);
  render(<App />);
  return fetcher;
}
async function login() {
  fireEvent.change(await screen.findByPlaceholderText('operator@organization.test'), {
    target: { value: 'fixture' },
  });
  fireEvent.change(screen.getByPlaceholderText('Enter your password'), {
    target: { value: 'synthetic' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
}
afterEach(() => {
  cleanup();
  tokenStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});
it('scrubs the QR, resumes after sign-in and requires explicit confirmation', async () => {
  const decision = `/workspaces/5/pairing/${reference}/decision`;
  const fetcher = setup('/pair#' + reference, {
    [`/pairing/${reference}`]: {
      deviceName: 'Test PC',
      platform: 'windows',
      phrase: 'blue river',
      expiresAt: future(),
      status: 'pending',
    },
    [decision]: { status: 'approved' },
  });
  await login();
  expect(await screen.findByText('blue river')).toBeVisible();
  expect(location.hash).toBe('');
  expect(JSON.stringify(history.state)).not.toContain(reference);
  expect(JSON.stringify(sessionStorage)).not.toMatch(/synthetic|aaaaaaaa/);
  const approve = screen.getByRole('button', { name: /Approve pairing/ });
  expect(approve).toBeDisabled();
  expect(fetcher.mock.calls.some(([u]) => u.endsWith(decision))).toBe(false);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(approve);
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      '/api/v1' + decision,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ approve: true, phrase: 'blue river' }),
      }),
    ),
  );
  expect(await screen.findByText(/Pairing approved/)).toBeVisible();
});
it.each([
  ['File Patterns','filePatterns',{filePattern:'a',blockedFiles:['b'],paths:['c']}],
  ['Command Patterns','commandPatterns',{commandPattern:'a',blockedCommands:['b','c']}],
  ['General Patterns','patterns',{pattern:'a',regex:'b',keywords:['c']}],
] as const)('edits %s without hidden aliases or splitting commas', async (label,key,aliases) => {
  const condition = { ...aliases, [key]:['/demo{1,3}/'], eventTypes:['file.read'] };
  const version = {id:3,versionNumber:1,policy_rules:[{id:8,ruleType:'SENSITIVE_DATA',effect:'BLOCK',enabled:true,position:0,condition}]};
  const policy = {id:2,name:'Legacy',priority:10,status:'DISABLED',currentVersion:version};
  const fetcher = setup('/policies', {
    '/workspaces/5/policy':[policy], '/workspaces/5/policy/2':policy,
    '/workspaces/5/policy/2/versions':[version], '/workspaces/5/devices':[],
  });
  await login();
  fireEvent.click(await screen.findByText('Inspect'));
  fireEvent.click(await screen.findByText('Edit policy'));
  const field = await screen.findByLabelText(label);
  expect(field).toHaveValue('/demo{1,3}/\na\nb\nc');
  fireEvent.change(screen.getByLabelText('Initial Status'),{target:{value:'ACTIVE'}});
  const other = screen.getByLabelText(key === 'patterns' ? 'File Patterns' : 'General Patterns');
  fireEvent.change(other,{target:{value:Array(97).fill('demo').join('\n')}});
  expect(screen.getByRole('alert')).toHaveTextContent(/100 patterns/);
  expect(screen.getByText('Save version')).toBeDisabled();
  fireEvent.change(other,{target:{value:'a'.repeat(257)}});
  expect(screen.getByRole('alert')).toHaveTextContent(/256 characters/);
  expect(screen.getByText('Save version')).toBeDisabled();
  fireEvent.change(other,{target:{value:''}});
  fireEvent.change(field,{target:{value:'/demo{1,3}/\nreplacement'}});
  fireEvent.click(screen.getByText('Save version'));
  await waitFor(()=>expect(fetcher.mock.calls.some(([,o])=>o.method==='PATCH')).toBe(true));
  const [,opts] = fetcher.mock.calls.find(([,o])=>o.method==='PATCH')!;
  expect(JSON.parse(String(opts.body)).rules[0].condition).toEqual({[key]:['/demo{1,3}/','replacement'],eventTypes:['file.read']});
});
it('replaces legacy block conditions without leaving hidden matches', async () => {
  const condition = { sensitiveType:'API_KEY', categories:['EMAIL'], eventType:'file.read', toolName:'Read', pathClasses:['env_file'], commandRiskLevel:'high' };
  const version = { id:3, versionNumber:1, policy_rules:[{id:8, ruleType:'SENSITIVE_DATA', effect:'BLOCK', enabled:true, position:0, condition}] };
  const policy = { id:2, name:'Legacy', priority:10, status:'DISABLED', currentVersion:version };
  const fetcher = setup('/policies', {
    '/workspaces/5/policy':[policy], '/workspaces/5/policy/2':policy,
    '/workspaces/5/policy/2/versions':[version], '/workspaces/5/devices':[],
  });
  await login();
  fireEvent.click(await screen.findByText('Inspect'));
  fireEvent.click(await screen.findByText('Edit policy'));
  const sensitive = await screen.findByLabelText('Sensitive Types / Categories');
  const events = screen.getByLabelText('Event Types');
  const tools = screen.getByPlaceholderText('Read, Edit, Bash');
  expect(sensitive).toHaveValue('API_KEY, EMAIL');
  expect(events).toHaveValue('file.read');
  expect(tools).toHaveValue('Read');
  expect(screen.getByLabelText('ENV_FILE')).toBeChecked();
  expect(screen.getByLabelText('high')).toBeChecked();
  fireEvent.click(screen.getByLabelText('high'));
  fireEvent.click(screen.getByLabelText('elevated'));
  expect(screen.getByText(/connected agent rejects/i)).toBeVisible();
  fireEvent.click(screen.getByLabelText('ENV_FILE'));
  fireEvent.click(screen.getByLabelText('CONFIG_FILE'));
  fireEvent.change(sensitive,{target:{value:'ENV_FILE'}});
  fireEvent.change(events,{target:{value:''}});
  fireEvent.change(tools,{target:{value:'Edit'}});
  fireEvent.change(screen.getByLabelText('Initial Status'),{target:{value:'ACTIVE'}});
  fireEvent.click(screen.getByText('Save version'));
  expect(screen.getByText(/Rule #1 cannot be published/)).toBeVisible();
  expect(fetcher.mock.calls.some(([,o])=>o.method==='PATCH')).toBe(false);
  fireEvent.change(screen.getByLabelText('Initial Status'),{target:{value:'DISABLED'}});
  fireEvent.click(screen.getByText('Save version'));
  await waitFor(()=>expect(fetcher.mock.calls.some(([,o])=>o.method==='PATCH')).toBe(true));
  const [, opts] = fetcher.mock.calls.find(([,o])=>o.method==='PATCH')!;
  expect(JSON.parse(String(opts.body)).rules[0].condition).toEqual({sensitiveTypes:['ENV_FILE'], toolNames:['Edit'], pathClasses:['CONFIG_FILE'], commandRiskLevels:['elevated']});
});
it.each([false,true])('edits a scoped block preserving other fields (device only: %s)', async (deviceOnly) => {
  const rule = {
    id: 8,
    ruleType: 'SENSITIVE_DATA',
    effect: 'BLOCK',
    position: 0,
    enabled: true,
    condition: deviceOnly ? {deviceIds:['7']} : { filePatterns: ['*.fixture'], tools: ['Read'] },
  };
  const version = { id: 3, versionNumber: 1, policy_rules: [rule] };
  const policy = {
    id: 2,
    name: 'Scoped',
    priority: 10,
    status: 'DISABLED',
    currentVersion: version,
  };
  const fetcher = setup('/policies', {
    '/workspaces/5/policy': [policy],
    '/workspaces/5/policy/2': policy,
    '/workspaces/5/policy/2/versions': [version],
    '/workspaces/5/devices': [{ id: 7, deviceName: 'Test PC' }],
  });
  await login();
  fireEvent.click(await screen.findByText('Inspect'));
  fireEvent.click(await screen.findByText('Edit policy'));
  const device=await screen.findByLabelText(/Test PC/);
  const broad = /Block applies to every matching action/;
  if(deviceOnly){
    expect(screen.getByText(broad)).toHaveTextContent('selected devices · all AI tools');
    expect(device).toBeChecked();
    fireEvent.click(device);
    fireEvent.click(screen.getByText('Save version'));
    expect(fetcher.mock.calls.some(([,o])=>o.method==='PATCH')).toBe(false);
  }
  expect(screen.getByText(broad)).toHaveTextContent('all workspace devices · all AI tools');
  fireEvent.click(device);
  if(!deviceOnly){
    fireEvent.click(screen.getByLabelText('Codex CLI'));
    expect(screen.queryByText(broad)).not.toBeInTheDocument();
  }
  fireEvent.click(screen.getByText('Save version'));
  await waitFor(() =>
    expect(fetcher.mock.calls.find(([, o]) => o.method === 'PATCH')).toBeDefined(),
  );
  const [, options] = fetcher.mock.calls.find(([, o]) => o.method === 'PATCH')!;
  expect(JSON.parse(String(options.body)).rules[0].condition).toEqual({
    ...rule.condition,
    deviceIds: ['7'],
    ...(deviceOnly?{}:{connectors: ['codex']}),
  });
});
it('rejects a mismatched approval and allows manual retry only after fresh pending history', async () => {
  const path = '/workspaces/5/approvals';
  const rows = [{ id: 'review', deviceId: '7', version: 'v1', tool: 'codex', action: 'Read',
    status: 'pending', expiresAt: future(), createdAt: new Date().toISOString() }];
  const fetcher = setup('/approvals', { [path]: rows }, 'ADMIN');
  await login();
  const approve = await screen.findByText('Approve once');
  let release!: (value: Response) => void;
  const refresh = new Promise<Response>((resolve) => { release = resolve; });
  fetcher.mockResolvedValueOnce(Response.json({ status: 'denied' })).mockReturnValueOnce(refresh);
  fireEvent.click(approve);
  expect(await screen.findByText(/Not confirmed/)).toBeVisible();
  expect(screen.queryByText(/Decision: denied/)).toBeNull();
  expect(screen.queryByText('Approve once')).toBeNull();
  release(Response.json(rows));
  const retry = await screen.findByText('Approve once');
  fetcher.mockResolvedValueOnce(Response.json({ status: 'approved' }));
  fireEvent.click(retry);
  expect(await screen.findByText(/Decision: approved/)).toBeVisible();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/decision'))).toHaveLength(2);
});

it('decides only a fresh pending approval once and disables decisions offline', async () => {
  const pending = {
    id: 'req1',
    deviceId: '7',
    version: 'v1-0123456789abcdef',
    tool: 'codex',
    action: 'Read',
    status: 'pending',
    expiresAt: future(),
    createdAt: new Date().toISOString(),
  };
  const fetcher = setup('/approvals', {
    '/workspaces/5/approvals': [
      pending,
      { ...pending, id: 'req2', expiresAt: new Date(0).toISOString() },
    ],
    '/workspaces/5/approvals/req1/decision': { status: 'approved' },
  });
  await login();
  const approve = await screen.findByText('Approve once');
  fireEvent(window, new Event('offline'));
  expect(approve).toBeDisabled();
  fireEvent(window, new Event('online'));
  await waitFor(() => expect(approve).toBeEnabled());
  fireEvent.click(approve);
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      '/api/v1/workspaces/5/approvals/req1/decision',
      expect.objectContaining({ method: 'POST', body: '{"approve":true}' }),
    ),
  );
  expect(await screen.findByText(/Decision: approved/)).toBeVisible();
});
it('shows actual device presence and carries the device/tool into activity', async () => {
  const fetcher = setup('/devices', {
    '/workspaces/5/devices': [{ id: 7, deviceName: 'Test PC', deviceStatus: 'ACTIVE' }],
    '/workspaces/5/presence': [
      {
        deviceId: '7',
        version: 'v1-0123456789abcdef',
        desiredVersion: 'v2-0123456789abcdef',
        updatedAt: new Date().toISOString(),
        sync: 'applied',
        backlog: 4,
        detector: false,
        agentVersion: '1.2',
        tools: [
          { id: 'codex', version: '1.2', scope: 'user', state: 'monitoring', lastEvent: null },
        ],
      },
    ],
  });
  await login();
  expect(await screen.findByText(/Monitoring only/)).toBeVisible();
  expect(screen.getByText(/Policy pending/)).toBeVisible();
  fireEvent.click(screen.getByText('Recent activity'));
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(([url]) => url.includes('/events?') && url.includes('deviceId=7')),
    ).toBe(true),
  );
  expect(screen.getByLabelText('AI tool')).toHaveValue('codex');
});
it('filters by recorded outcome and tool, showing safe reason and next step', async () => {
  const row = {
    eventId: 'synthetic-1',
    deviceId: '7',
    eventType: { code: 'file.read' },
    summary: 'Codex CLI file read',
    attributes: [
      { attributeKey: 'policyDecision', stringValue: 'BLOCK' },
      { attributeKey: 'reasonCode', stringValue: 'SENSITIVE_FILE_DENIED' },
      { attributeKey: 'ruleId', numericValue: 42 },
      { attributeKey: 'policyVersionId', numericValue: 6 },
      { attributeKey: 'connector', stringValue: 'codex' },
      { attributeKey: 'policyVersion', stringValue: 'v2-abcdef0123456789' },
      { attributeKey: 'enforcement', stringValue: 'monitor_only' },
    ],
  };
  setup('/events', {
    '/workspaces/5/events?page=1&limit=20': {
      data: [row, { ...row, eventId: 'synthetic-2', summary: 'Cursor file read',attributes:[{attributeKey:'connector',stringValue:'cursor'},{attributeKey:'policyDecision',stringValue:'BLOCK'}] }],
      meta: { total: 2, totalPages: 1, page: 1, limit: 20 },
    },
  });
  await login();
  await screen.findByText('Codex CLI file read');
  fireEvent.change(screen.getByLabelText('AI tool'), { target: { value: 'codex' } });
  fireEvent.change(screen.getByLabelText('Outcome or decision'), { target: { value: 'BLOCK' } });
  await waitFor(() => expect(screen.queryByText('Cursor file read')).toBeNull());
  expect(screen.getByText(/Rule #42/)).toHaveTextContent('version #6');
  expect(screen.getByText(/SENSITIVE_FILE_DENIED/)).toBeVisible();
  expect(screen.getByText(/Prevention not confirmed/)).toBeVisible();
  expect(screen.getByText(/Monitoring only/)).toBeVisible();
  expect(screen.getByText(/v2-abcdef0123456789/)).toBeVisible();
});
it('sends only generic opt-in notifications and locks a shared session', async () => {
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const requestPermission = vi.fn().mockResolvedValue('granted');
  vi.stubGlobal('Notification', { requestPermission, permission: 'granted' });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => ({ showNotification }) },
  });
  const approvals: unknown[] = [];
  const fetcher = setup('/settings', {
    '/workspaces/5/approvals': approvals,
    '/workspace/5/alerts': [],
    '/workspace/5/members': [],
  });
  await login();
  const enable = await screen.findByText('Enable notifications');
  expect(requestPermission).not.toHaveBeenCalled();
  fireEvent.click(enable);
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/approvals'))).toBe(true),
  );
  approvals.push({
    id: 'private-request',
    deviceId: 'private-device',
    action: 'private-action',
    status: 'pending',
    expiresAt: future(),
  });
  fireEvent(window, new Event('online'));
  await waitFor(() => expect(showNotification).toHaveBeenCalledTimes(1));
  expect(JSON.stringify(showNotification.mock.calls)).not.toMatch(/private-|Test team/);
  fireEvent.click(screen.getByText('Lock now'));
  expect(await screen.findByText('Sign In')).toBeVisible();
  expect(tokenStorage.getAccessToken()).toBeNull();
});
async function openVersionPreview() {
  const fetcher = setup('/simulator', {
    '/workspaces/5/devices': [],
    '/workspaces/5/policy': [{ id: 4, name: 'Synthetic', status: 'DISABLED' }, { id: 7, name: 'Other', status: 'ACTIVE' }],
    '/workspaces/5/policy/4/versions': [{ id: 12, versionNumber: 3 }],
    '/workspaces/5/policy/4/test': { versionId: 12, decision: 'ALLOW', reason: 'No rule matched' },
  }, 'MEMBER');
  await login();
  fireEvent.click(await screen.findByRole('tab', { name: 'Test Specific Policy Version' }));
  await screen.findByText('v3 (Latest)');
  return fetcher;
}
it('locks version previews when the next policy cannot load versions', async () => {
  const fetcher = await openVersionPreview();
  fireEvent.change(screen.getByLabelText('Target Policy'), { target: { value: '7' } });
  await screen.findByText('Policy version test failed');
  expect(screen.queryByText('v3 (Latest)')).toBeNull();
  const run = screen.getByText('Test Policy Version');
  expect(run).toBeDisabled();
  fireEvent.submit(run.closest('form')!);
  expect(fetcher.mock.calls.some(([u]) => u.endsWith('/7/test'))).toBe(false);
  fireEvent.change(screen.getByLabelText('Target Policy'), { target: { value: '4' } });
  await screen.findByText('v3 (Latest)');
  expect(screen.getByText('Test Policy Version')).toBeEnabled();
});
it('discards late version previews after leaving the tab', async () => {
  const fetcher = await openVersionPreview();
  let finish!: (response: Response) => void;
  fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByText('Test Policy Version'));
  fireEvent.click(screen.getByRole('tab', { name: /Workspace Simulation/ }));
  finish(Response.json({ versionId: 12, decision: 'ALLOW', reason: 'Discarded preview' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Test Specific Policy Version' }));
  await screen.findByText('v3 (Latest)');
  expect(screen.queryByText('Discarded preview')).toBeNull();
  expect(screen.getByText('Test Policy Version')).toBeEnabled();
});
it('does not request version previews or policy lists for viewers', async () => {
  const fetcher = setup('/simulator', { '/workspaces/5/devices': [] }, 'VIEWER');
  await login();
  fireEvent.click(await screen.findByRole('tab', { name: 'Test Specific Policy Version' }));
  await screen.findByText(/Single-policy version test requires/);
  expect(fetcher.mock.calls.some(([url]) => url.includes('/policy'))).toBe(false);
});
it('distinguishes failed policy loading from an empty list for version previews', async () => {
  setup('/simulator', { '/workspaces/5/devices': [] }, 'MEMBER');
  await login();
  fireEvent.click(await screen.findByRole('tab', { name: 'Test Specific Policy Version' }));
  await waitFor(() => expect(screen.queryByText('Loading workspace policies…')).toBeNull());
  expect(screen.queryByText('No policies available to test')).toBeNull();
  expect(screen.getByText(/Failed to load workspace policies/)).toBeVisible();
});
it('rejects version previews for a different snapshot', async () => {
  const fetcher = await openVersionPreview();
  fetcher.mockResolvedValueOnce(Response.json({ versionId: 11, decision: 'ALLOW', reason: 'Wrong snapshot' }));
  fireEvent.click(screen.getByText('Test Policy Version'));
  await waitFor(() => expect(screen.queryByText('Testing Version…')).toBeNull());
  expect(screen.queryByText('Wrong snapshot')).toBeNull();
  expect(screen.getByText(/different version/i)).toBeVisible();
});
it('clears stale version previews on conflict and supports manual retry', async () => {
  const fetcher = await openVersionPreview();
  const run = screen.getByText('Test Policy Version');
  fireEvent.click(run);
  await screen.findByText('No rule matched');
  fetcher.mockResolvedValueOnce(Response.json({ message: 'private-fixture' }, { status: 409 }));
  fireEvent.click(run);
  expect(run).toBeDisabled();
  await screen.findByText('Policy version test failed');
  expect(screen.queryByText('No rule matched')).toBeNull();
  expect(screen.queryByText(/private-fixture/)).toBeNull();
  expect(screen.getByText(/conflict/i)).toBeVisible();
  fireEvent.click(run);
  expect(await screen.findByText('No rule matched')).toBeVisible();
  fireEvent.change(screen.getByLabelText('Synthetic Event Type'), { target: { value: 'file.edit' } });
  expect(screen.queryByText('No rule matched')).toBeNull();
});
it('explains field-only version previews before and after a match check', async () => {
  await openVersionPreview();
  expect(screen.queryByText(/ignores device, tool, path and pattern/i)).not.toBeNull();
  fireEvent.click(screen.getByText('Test Policy Version'));
  await screen.findByText('No rule matched');
  expect(screen.getByText(/field-only preview.*not permission/i)).toBeVisible();
});
it('labels incomplete metadata previews without claiming enforcement or approval', async () => {
  setup('/simulator', {
    '/workspaces/5/devices': [], '/workspaces/5/policy': [],
    '/workspaces/5/policy/simulate': { decision: 'ALLOW', matchedRuleId: null,
      matchedPolicyId: null, matchedPolicyName: null, categories: [],
      reasonCode: 'NO_ACTIVE_POLICY_RULE_MATCHED', skippedPatternRules: 2 },
  });
  await login();
  fireEvent.click(await screen.findByRole('button', { name: /Protected Secret File Read/i }));
  fireEvent.click(screen.getByRole('button', { name: /Run Simulation/i }));
  expect(await screen.findByText(/Local pattern rules skipped: 2/)).toHaveTextContent(/not permission/i);
  expect(screen.getByText(/higher policy priority/i)).toHaveTextContent(/hard blocks cannot be approved/i);
  expect(screen.queryByText('Enforcement Decision')).not.toBeInTheDocument();
  expect(screen.getByText('Partial preview')).toBeVisible();
});
it('simulates with the selected device id', async () => {
  const fetcher = setup('/simulator', {
    '/workspaces/5/devices': [{ id: 7, deviceName: 'Fixture laptop' }],
    '/workspaces/5/policy': [],
  });
  await login();
  await screen.findByText(/Fixture laptop/);
  fireEvent.change(screen.getByLabelText('Simulate for device'), { target: { value: '7' } });
  fireEvent.click(screen.getByRole('button', { name: /Protected Secret File Read/i }));
  fireEvent.click(screen.getByRole('button', { name: /Run Simulation/i }));
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some(
        ([url, o]) =>
          url.endsWith('/policy/simulate') && JSON.parse(String(o.body)).deviceId === '7',
      ),
    ).toBe(true),
  );
});
it('offers QR instructions rather than manual enrollment with no computers', async () => {
  setup('/devices', { '/workspaces/5/devices': [], '/workspaces/5/presence': [] });
  await login();
  await screen.findByText('No workstations enrolled yet');
  expect(screen.queryByText('Enroll First Device')).toBeNull();
  expect(screen.getByText(/Scan the QR/)).toBeVisible();
});
it('clears the confirmation and rechecks permissions on workspace change', async () => {
  const fetcher = setup('/pair#' + reference, {
    '/user/me/workspaces': [
      { id: 5, name: 'Test team', myRole: 'OWNER' },
      { id: 6, name: 'Other', myRole: 'VIEWER' },
    ],
    [`/pairing/${reference}`]: {
      deviceName: 'Test PC',
      platform: 'windows',
      phrase: 'blue river',
      expiresAt: future(),
      status: 'pending',
    },
  });
  await login();
  fireEvent.click(await screen.findByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Workspace'), { target: { value: '6' } });
  await screen.findByText(/Choose a workspace where/);
  expect(screen.queryByText('Approve pairing')).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.endsWith('/decision'))).toBe(false);
});
const observation = {
  eventId: 'observed', deviceId: '7', severity: 'HIGH', summary: 'Observed operation',
  occurredAt: '2026-12-01T10:00:00Z', eventType: { code: 'file.read' },
  attributes: [
    { attributeKey: 'operation', stringValue: 'read_file' },
    { attributeKey: 'connector', stringValue: 'codex' },
    { attributeKey: 'policyDecision', stringValue: 'BLOCK' },
    { attributeKey: 'enforcement', stringValue: 'deny_requested' },
    { attributeKey: 'categories', stringValue: '["ENV_FILE"]' },
    { attributeKey: 'modelStatus', stringValue: 'onnx' },
    { attributeKey: 'modelCategories', stringValue: '["EMAIL","PERSON"]' },
    { attributeKey: 'modelCount', numericValue: 3 },
    { attributeKey: 'modelLatencyMs', numericValue: 4.5 },
    { attributeKey: 'auditMaskCount', numericValue: 2 },
  ],
};
const activityPage = { data: [observation], meta: { total: 6, totalPages: 2, page: 1, limit: 5 } };

it.each([
  ['file_content', 'File content'],
  ['tool_arguments', 'Tool arguments'],
  ['not_inspected', 'Not inspected'],
  ['unknown-scope', 'unreported'],
])('shows inspection scope %s without claiming prevention', async (scope, label) => {
  const row = { ...observation, attributes: [
    ...observation.attributes, { attributeKey: 'inspectionScope', stringValue: scope },
  ] };
  setup('/', { '/workspaces/5/events?page=1&limit=5': { ...activityPage, data: [row] } });
  await login();
  await screen.findByText(/Local detector: ONNX/);
  expect(screen.queryByText(`Inspection scope: ${label}`)).toBeInTheDocument();
  expect(screen.getByText('Denial requested')).toBeVisible();
  expect(screen.getByText(/Prevention not confirmed/)).toBeVisible();
});
it('shows privacy activity from workspace events and pages through legacy reports', async () => {
  setup('/', {
    '/workspaces/5/events?page=1&limit=5': activityPage,
    '/workspaces/5/events?page=2&limit=5': {
      data: [{ ...observation, attributes: [] }], meta: { ...activityPage.meta, page: 2 },
    },
  });
  await login();
  await screen.findByText('Recent privacy activity');
  expect(await screen.findByText(/Local detector: ONNX/)).toHaveTextContent('4.5 ms');
  for (const text of ['read_file', 'Denial requested', 'Decision: BLOCK', 'Rules: ENV_FILE',
    'Model findings: 3 · EMAIL, PERSON', 'Audit masks: 2', 'local audit copy only', 'not tool input']) {
    expect(document.body).toHaveTextContent(text);
  }
  expect(screen.getByRole('link', { name: /All activity/ })).toHaveAttribute('href', '/events');
  fireEvent.click(screen.getByRole('button', { name: 'Older' }));
  expect(await screen.findByText('Local detector: unreported')).toBeVisible();
  expect(screen.getByText('Inspection scope: unreported')).toBeVisible();
  expect(screen.getByText('Audit masks: unreported')).toBeVisible();
});
it('marks privacy activity stale offline, refreshes on reconnect and isolates workspaces', async () => {
  const page = { ...activityPage };
  setup('/', {
    '/user/me/workspaces': [5, 6].map(id => ({ id, name: `Team ${id}`, myRole: 'OWNER' })),
    '/workspaces/5/events?page=1&limit=5': page,
  });
  await login();
  await screen.findByText('Observed operation');
  fireEvent(window, new Event('offline'));
  expect(screen.getByText(/Activity is stale/)).toBeVisible();
  page.data = [{ ...observation, summary: 'New observation' }];
  fireEvent(window, new Event('online'));
  await screen.findByText('New observation');
  fireEvent.change(screen.getByLabelText('Switch active workspace'), { target: { value: '6' } });
  expect(screen.queryByText('New observation')).toBeNull();
  expect(await screen.findByText(/Activity unavailable/)).toBeVisible();
});
it('drills into privacy activity without exposing invalid, sensitive or redacted values', async () => {
  const row = { ...observation, attributes: [
    { attributeKey: 'modelStatus', stringValue: 'rules_only' },
    { attributeKey: 'modelCategories', stringValue: '["UNSAFE_MARKER"]' },
    { attributeKey: 'modelCount', numericValue: 0 },
    { attributeKey: 'auditMaskCount', numericValue: 0 },
    { attributeKey: 'categories', stringValue: 'UNSAFE_MARKER' },
    { attributeKey: 'operation', stringValue: 'UNSAFE_MARKER', isSensitive: true },
    { attributeKey: 'reasonCode', stringValue: 'UNSAFE_MARKER', isRedacted: true },
  ] };
  setup('/', {
    '/workspaces/5/events?page=1&limit=5': activityPage,
    '/workspaces/5/events?page=1&limit=20': { ...activityPage, data: [row] },
    '/workspaces/5/events/observed': row,
    '/workspaces/5/events/observed/attributes': row.attributes,
    '/workspaces/5/events/observed/timeline': {},
  });
  await login();
  fireEvent.click(await screen.findByRole('link', { name: 'Observed operation' }));
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(dialog).toHaveTextContent('Local detector: Rules only'));
  expect(dialog).toHaveTextContent('local audit copy only');
  expect(screen.getAllByText('Audit masks: 0')).toHaveLength(2);
  expect(screen.getAllByText('Model findings: 0 · unreported')).toHaveLength(2);
  expect(document.body).not.toHaveTextContent('UNSAFE_MARKER');
});
it('shows structured privacy activity classifications and warns when Events goes offline', async () => {
  const row = { ...observation, attributes: [
    { attributeKey: 'modelStatus', stringValue: 'failed' },
    { attributeKey: 'modelCategories', jsonValue: ['PHONE'] },
    { attributeKey: 'categories', jsonValue: ['SECRET_KEY'] },
    { attributeKey: 'modelCount', numericValue: 1 },
    { attributeKey: 'auditMaskCount', numericValue: 17, isRedacted: true },
  ] };
  setup('/events', { '/workspaces/5/events?page=1&limit=20': { ...activityPage, data: [row] } });
  await login();
  await screen.findByText('Local detector: Failed');
  expect(screen.getByText('Model findings: 1 · PHONE')).toBeVisible();
  expect(screen.getByText('Rules: SECRET_KEY')).toBeVisible();
  expect(screen.getByText('Audit masks: unreported')).toBeVisible();
  fireEvent(window, new Event('offline'));
  expect(screen.getByText(/Events are stale/)).toBeVisible();
  expect(document.body).not.toHaveTextContent('Zero-Leak Telemetry Guarantee');
});