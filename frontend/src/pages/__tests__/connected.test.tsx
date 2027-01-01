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
it('edits a policy using scoped condition DTO and preserves other fields', async () => {
  const rule = {
    id: 8,
    ruleType: 'SENSITIVE_DATA',
    effect: 'BLOCK',
    position: 0,
    enabled: true,
    condition: { filePatterns: ['*.fixture'], tools: ['Read'] },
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
  fireEvent.click(await screen.findByLabelText(/Test PC/));
  fireEvent.click(screen.getByLabelText('Codex CLI'));
  fireEvent.click(screen.getByText('Save version'));
  await waitFor(() =>
    expect(fetcher.mock.calls.find(([, o]) => o.method === 'PATCH')).toBeDefined(),
  );
  const [, options] = fetcher.mock.calls.find(([, o]) => o.method === 'PATCH')!;
  expect(JSON.parse(String(options.body)).rules[0].condition).toEqual({
    ...rule.condition,
    deviceIds: ['7'],
    connectors: ['codex'],
  });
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
