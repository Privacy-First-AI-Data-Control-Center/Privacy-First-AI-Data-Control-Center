import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { AppShell } from './AppShell';

const { clearLocalSession, logoutAll } = vi.hoisted(() => ({ clearLocalSession: vi.fn(), logoutAll: vi.fn() }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ clearLocalSession, user: { id: 7 } }) }));
vi.mock('../context/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspaces: [], activeRole: 'VIEWER' }),
}));
import { cleanup, waitFor } from '@testing-library/react';
import { afterEach } from 'vitest';
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const deleteAccount = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ apiClient: { auth: { logoutAll, deleteAccount }, health: { check: () => new Promise(() => {}) } } }));

it('requires typed confirmation and a deletion acknowledgement matching the current user', async () => {
  render(<MemoryRouter><AppShell /></MemoryRouter>);
  const panel = openAccount();
  fireEvent.click(panel.getByText('Delete account'));
  const confirm = panel.getByText('Confirm deletion');
  fireEvent.click(confirm);
  const input = panel.getByLabelText('Type DELETE to confirm');
  expect(input).toHaveFocus();
  expect(input).toHaveAttribute('aria-invalid', 'true');
  expect(deleteAccount).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'DELETE' } });
  deleteAccount.mockResolvedValueOnce('User with id: 8 deleted successfully').mockResolvedValueOnce('User with id: 7 deleted successfully');
  fireEvent.click(confirm);
  expect(confirm).toBeDisabled();
  await panel.findByRole('alert');
  expect(clearLocalSession).not.toHaveBeenCalled();
  fireEvent.click(panel.getByText('Confirm deletion'));
  await waitFor(() => expect(clearLocalSession).toHaveBeenCalledOnce());
});

function openAccount() {
  fireEvent.click(screen.getByLabelText('Open navigation menu'));
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Account security'));
  return within(screen.getByRole('dialog', { name: 'Account security' }));
}

it('requires confirmation and a positive all-session acknowledgement before clearing local state', async () => {
  render(<MemoryRouter><AppShell /></MemoryRouter>);
  const panel = openAccount();
  logoutAll.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true });
  const start = panel.getByText('Sign out everywhere');
  fireEvent.click(start);
  fireEvent.click(panel.getByText('Cancel'));
  expect(logoutAll).not.toHaveBeenCalled();
  fireEvent.click(panel.getByText('Sign out everywhere'));
  const confirm = panel.getByText('Confirm sign out');
  fireEvent.click(confirm);
  expect(confirm).toBeDisabled();
  await panel.findByRole('alert');
  expect(clearLocalSession).not.toHaveBeenCalled();
  fireEvent.click(panel.getByText('Confirm sign out'));
  await waitFor(() => expect(clearLocalSession).toHaveBeenCalledOnce());
});

it('supports skipping navigation, dismissing the drawer and selecting the current route', () => {
  render(<MemoryRouter><AppShell /></MemoryRouter>);
  const trigger = screen.getByRole('button', { name: 'Open navigation menu' });
  trigger.focus();
  fireEvent.click(trigger);
  const drawer = screen.getByRole('dialog', { name: 'Navigation' });
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(trigger).toHaveAttribute('aria-controls', drawer.id);
  expect(within(drawer).getByLabelText('Close navigation')).toHaveFocus();
  const switcher = within(drawer).getByLabelText('Switch active workspace');
  expect(document.querySelectorAll(`#${switcher.id}`)).toHaveLength(1);
  expect(within(drawer).queryByText('Audit Logs')).toBeNull();
  fireEvent.keyDown(drawer, { key: 'Escape' });
  expect(trigger).toHaveFocus();
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(trigger);
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Overview'));
  expect(screen.queryByRole('dialog')).toBeNull();
  const main = screen.getByRole('main');
  expect(screen.getByText('Skip to content')).toHaveAttribute('href', `#${main.id}`);
  expect(main).toHaveAttribute('tabindex', '-1');
});
