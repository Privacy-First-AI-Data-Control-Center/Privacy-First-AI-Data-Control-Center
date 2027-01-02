import { afterEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  AccountAccess,
  EmailActions,
  InvitationManager,
} from '../../components/AccountActions';
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function stub(...responses: unknown[]) {
  const fetch = vi.fn(async (_url: string, _options: RequestInit) =>
    Response.json(responses.shift()),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const fill = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
it('requests recovery and verifies email without logging in', async () => {
  const send = stub({ success: true }, { success: true }, { success: true });
  render(<EmailActions />);
  click('Forgot password?');
  fill('Account email', 'a@example.test');
  click('Send email');
  await screen.findByText(/choose Use a reset token/);
  click('Resend verification');
  fill('Account email', 'a@example.test');
  click('Send email');
  await screen.findByText(/choose Verify email/);
  click('Verify email');
  fill('Verification token', 'a'.repeat(64));
  click('Confirm email');
  await screen.findByText('Email verified.');
  expect(send.mock.calls.map((args) => args[0])).toEqual([
    '/api/v1/auth/forgot-password',
    '/api/v1/auth/resend-verification',
    '/api/v1/auth/verify-email',
  ]);
});
it('creates a scoped invitation then withdraws it', async () => {
  const send = stub(
    [],
    { id: 'test' },
    [
      {
        id: 'test',
        email: 'a@example.test',
        role: 'MEMBER',
        expiresAt: '2028-01-01',
      },
    ],
    { success: true },
    [],
  );
  render(<InvitationManager workspaceId={7} />);
  click('Invite by email');
  await waitFor(() =>
    expect(screen.getByText('Send invitation')).toBeEnabled(),
  );
  fill('Invite email', 'a@example.test');
  fill('Invitation role', 'MEMBER');
  click('Send invitation');
  await screen.findByText('Invitation created.');
  click('Withdraw');
  await screen.findByText('Invitation withdrawn.');
  expect(send).toHaveBeenCalledWith(
    '/api/v1/workspaces/7/invitations/test',
    expect.objectContaining({ method: 'DELETE' }),
  );
});
it('accepts invitations and revokes only the selected session', async () => {
  const refresh = vi.fn(async () => undefined);
  const sessions = [
    {
      id: 'one',
      current: true,
      createdAt: '2027-01-01',
      expiresAt: '2027-01-08',
    },
    {
      id: 'two',
      current: false,
      createdAt: '2027-01-02',
      expiresAt: '2027-01-09',
    },
  ];
  const send = stub(
    [{ id: 'invite', name: 'Team', role: 'VIEWER', expiresAt: '2028-01-01' }],
    sessions,
    { workspaceId: 9 },
    [],
    sessions,
    { success: true },
    [],
    sessions.slice(0, 1),
  );
  render(<AccountAccess refresh={refresh} />);
  click('Invitations and active sessions');
  await screen.findByText('Accept invitation');
  click('Accept invitation');
  await screen.findByText('Workspace joined.');
  expect(refresh).toHaveBeenCalledWith(9);
  click('Revoke session');
  await screen.findByText('Session revoked.');
  expect(send).toHaveBeenCalledWith(
    '/api/v1/auth/sessions/two',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(screen.queryByText('Revoke session')).toBeNull();
});
