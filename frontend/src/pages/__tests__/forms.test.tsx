import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LoginPage } from '../LoginPage';
import { RegisterPage } from '../RegisterPage';
import { CreateWorkspaceModal } from '../../components/CreateWorkspaceModal';

const createWorkspace = vi.fn();
vi.mock('../../context/WorkspaceContext', () => ({ useWorkspace: () => ({ createWorkspace }) }));

const register = vi.fn();
const login = vi.fn();
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ login, register }) }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('validates reset credentials, handles rejection privately and returns to login', async () => {
  const send = vi.fn().mockResolvedValueOnce(new Response('synthetic-rejection', { status: 400 }))
    .mockResolvedValueOnce(Response.json({ success: true }));
  vi.stubGlobal('fetch', send);
  render(<MemoryRouter><LoginPage /></MemoryRouter>);
  fireEvent.click(screen.getByText('Use a reset token'));
  const submit = await screen.findByText('Reset password');
  fill('Reset token', '  ');
  fill('New password', '12345');
  fireEvent.click(submit);
  expect(screen.getByLabelText('Reset token')).toHaveFocus();
  invalid('New password', /6 characters/);
  fill('Reset token', ' sample ');
  fill('New password', ' 12345');
  fill('Confirm new password', '12345');
  fireEvent.click(submit);
  invalid('Confirm new password', /match/);
  expect(send).not.toHaveBeenCalled();
  fill('Confirm new password', ' 12345');
  fireEvent.click(submit);
  expect(submit).toBeDisabled();
  await screen.findByRole('alert');
  expect(screen.queryByText(/synthetic-rejection/)).toBeNull();
  const [url, request] = send.mock.calls[0];
  expect(url).toBe('/api/v1/auth/reset-password');
  expect(request.method).toBe('POST');
  expect(JSON.parse(request.body)).toEqual({ token: 'sample', newPassword: ' 12345' });
  fireEvent.click(submit);
  await screen.findByText('Password reset. Sign in with your new password.');
  expect(screen.queryByLabelText('Reset token')).toBeNull();
});

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function invalid(label: string, message: RegExp) {
  const input = screen.getByLabelText(label);
  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(input).toHaveAccessibleDescription(message);
}

it('links login errors, focuses the first invalid field and retries with the untouched password', async () => {
  login.mockRejectedValueOnce(new Error('Sign-in denied'));
  render(<MemoryRouter><LoginPage /></MemoryRouter>);
  const submit = screen.getByRole('button', { name: 'Sign In' });
  fill('Username or Email', '   ');
  fill('Password', '12345');
  fireEvent.click(submit);
  expect(login).not.toHaveBeenCalled();
  invalid('Username or Email', /username or email/i);
  invalid('Password', /6 characters/);
  expect(screen.getByLabelText('Username or Email')).toHaveFocus();
  fill('Username or Email', '  fixture  ');
  expect(screen.getByLabelText('Username or Email')).not.toHaveAttribute('aria-invalid', 'true');
  fill('Password', ' 1234 ');
  fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
  expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
  fireEvent.click(submit);
  expect(login).toHaveBeenCalledWith({ userId: 'fixture', password: ' 1234 ' });
  expect(await screen.findByText('Sign-in denied')).toBeVisible();
  expect(submit).toBeEnabled();
});

it('checks registration fields together and sends only normalized registration data', async () => {
  register.mockRejectedValueOnce(new Error('Username unavailable'));
  render(<MemoryRouter><RegisterPage /></MemoryRouter>);
  const submit = screen.getByRole('button', { name: 'Create Account' });
  fill('Display Name', ' ab ');
  fill('Username', '  ');
  fill('Work Email', 'bad@');
  fill('Password', 'short');
  fill('Confirm Password', 'secret');
  fireEvent.click(submit);
  expect(register).not.toHaveBeenCalled();
  invalid('Display Name', /3 characters/);
  invalid('Username', /username/i);
  invalid('Work Email', /valid email/i);
  invalid('Password', /6 characters/);
  invalid('Confirm Password', /do not match/);
  fill('Display Name', ' Team ');
  fill('Username', ' op ');
  fill('Work Email', 'TEST@Example.test');
  fill('Password', 'secret');
  expect(screen.getByLabelText('Confirm Password')).not.toHaveAttribute('aria-invalid', 'true');
  fireEvent.click(submit);
  expect(register).toHaveBeenCalledWith({
    displayName: 'Team', username: 'op', email: 'test@example.test', passwordHash: 'secret',
  });
  expect(await screen.findByText('Username unavailable')).toBeVisible();
});

it('validates the workspace name, exposes type selection and locks creation until settled', async () => {
  const onClose = vi.fn();
  createWorkspace.mockRejectedValueOnce(new Error('Workspace unavailable'));
  render(<CreateWorkspaceModal open onClose={onClose} />);
  const submit = screen.getByRole('button', { name: 'Create Workspace' });
  fill('Workspace Name', '    ');
  fireEvent.click(submit);
  expect(createWorkspace).not.toHaveBeenCalled();
  invalid('Workspace Name', /workspace name/i);
  expect(screen.getByRole('group', { name: 'Workspace Type' })).toBeVisible();
  const personal = screen.getByRole('button', { name: /Personal/ });
  fireEvent.click(personal);
  expect(personal).toHaveAttribute('aria-pressed', 'true');
  fill('Workspace Name', ' A ');
  fireEvent.click(submit);
  expect(submit).toBeDisabled();
  fireEvent.submit(screen.getByLabelText('Workspace Name').closest('form')!);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
  expect(createWorkspace).toHaveBeenCalledTimes(1);
  expect(createWorkspace).toHaveBeenCalledWith({ name: 'A', workspaceType: 'PERSONAL' });
  expect(await screen.findByText('Workspace unavailable')).toBeVisible();
  expect(submit).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('Workspace Name')).not.toHaveAttribute('aria-invalid', 'true');
});
