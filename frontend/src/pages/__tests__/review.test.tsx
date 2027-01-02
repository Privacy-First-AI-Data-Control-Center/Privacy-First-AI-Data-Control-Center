import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { apiClient, ApiError } from '../../lib/api';
import type { Alert } from '../../types/api';
import { ReviewPage } from '../ReviewPage';

function lookup(choice: string, field: string) {
  fireEvent.change(screen.getByLabelText('Review'), {
    target: { value: choice },
  });
  fireEvent.change(screen.getByLabelText(field), { target: { value: '12' } });
  fireEvent.click(screen.getByText('Show results'));
}
const alertRecord = {
  id: 12,
  workspaceId: 5,
  title: 'A'.repeat(220),
  severity: 'LOW',
} as Alert;
it('admin validates and saves alert changes once without truncating a long title', async () => {
  ctx.activeRole = 'ADMIN';
  vi.spyOn(apiClient.alerts, 'get').mockResolvedValue(alertRecord);
  const save = vi
    .spyOn(apiClient.alerts, 'update')
    .mockRejectedValueOnce(new ApiError(409, 'hidden'))
    .mockResolvedValue('Alert updated successfully');
  render(<ReviewPage />);
  lookup('Alert', 'Alert ID');
  const title = await screen.findByLabelText('Alert title');
  expect(title).toHaveValue(alertRecord.title);
  fireEvent.change(title, { target: { value: 'x'.repeat(256) } });
  const button = screen.getByText('Save alert');
  fireEvent.click(button);
  expect(screen.getByRole('alert')).toHaveTextContent(/255/);
  expect(title).toHaveFocus();
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(title, { target: { value: ' Revised ' } });
  fireEvent.change(screen.getByLabelText('Alert severity'), {
    target: { value: 'HIGH' },
  });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent(/conflict/i);
  expect(screen.queryByText(/hidden/)).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(5, 12, {
    title: 'Revised',
    severity: 'HIGH',
  });
  fireEvent.click(button);
  expect(await screen.findByText('Alert updated.')).toBeVisible();
  expect(screen.getByText('Revised')).toBeVisible();
});
it('member can read but cannot edit an alert', async () => {
  ctx.activeRole = 'MEMBER';
  vi.spyOn(apiClient.alerts, 'get').mockResolvedValue(alertRecord);
  render(<ReviewPage />);
  lookup('Alert', 'Alert ID');
  expect(await screen.findByText('LOW')).toBeVisible();
  expect(screen.queryByText('Save alert')).toBeNull();
});
it('member confirms a finding status and only accepts a matching result', async () => {
  ctx.activeRole = 'MEMBER';
  const api = vi
    .spyOn(apiClient, 'request')
    .mockResolvedValueOnce({ id: 12, status: 'OPEN' })
    .mockRejectedValueOnce(new ApiError(400, 'private detail'))
    .mockResolvedValueOnce({ id: 13, status: 'CONFIRMED' })
    .mockResolvedValueOnce({
      id: 12,
      status: 'CONFIRMED',
      raw: 'private detail',
    });
  const confirm = vi
    .spyOn(window, 'confirm')
    .mockReturnValueOnce(false)
    .mockReturnValue(true);
  render(<ReviewPage />);
  lookup('Finding details', 'Finding ID');
  const status = await screen.findByLabelText('Finding status');
  const button = screen.getByText('Save status');
  expect(button).toBeDisabled();
  fireEvent.change(status, { target: { value: 'CONFIRMED' } });
  fireEvent.click(button);
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/12.*CONFIRMED/));
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  expect(button).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent(/rejected/);
  expect(api).toHaveBeenLastCalledWith('/workspaces/5/findings/12/status', {
    method: 'PATCH',
    body: { status: 'CONFIRMED' },
  });
  fireEvent.click(button);
  expect(await screen.findByText(/Could not confirm/)).toBeVisible();
  fireEvent.click(button);
  expect(await screen.findByText('Finding status updated.')).toBeVisible();
  expect(button).toBeDisabled();
  expect(screen.queryByText('private detail')).toBeNull();
});
it('viewer cannot edit a finding', async () => {
  vi.spyOn(apiClient, 'request').mockResolvedValue({ id: 12, status: 'OPEN' });
  render(<ReviewPage />);
  lookup('Finding details', 'Finding ID');
  expect(await screen.findByText('OPEN')).toBeVisible();
  expect(screen.queryByText('Save status')).toBeNull();
});
it('owner renames a device only after validation and a positive acknowledgement', async () => {
  ctx.activeRole = 'OWNER';
  vi.spyOn(apiClient.devices, 'get').mockResolvedValue({
    id: 12,
    deviceName: 'Desk',
  } as import('../../types/api').Device);
  const save = vi
    .spyOn(apiClient.devices, 'update')
    .mockResolvedValueOnce('Failed to update')
    .mockResolvedValue('updated successfully');
  const view = render(<ReviewPage />);
  lookup('Device', 'Device ID');
  const field = await screen.findByLabelText('Device name');
  expect(field).toHaveValue('Desk');
  const button = screen.getByText('Save device');
  fireEvent.change(field, { target: { value: ' ' } });
  fireEvent.click(button);
  expect(field).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent(/required/i);
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: ' Lab ' } });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /could not confirm/i,
  );
  expect(save).toHaveBeenCalledWith(5, 12, { deviceName: 'Lab' });
  fireEvent.click(button);
  expect(await screen.findByText('Lab')).toBeVisible();
  ctx.activeRole = 'MEMBER';
  view.rerender(<ReviewPage />);
  lookup('Device', 'Device ID');
  expect(await screen.findByText('Desk')).toBeVisible();
  expect(screen.queryByLabelText('Device name')).toBeNull();
});
it('admin edits only the integration display name and rejects mismatched replies', async () => {
  ctx.activeRole = 'ADMIN';
  const item = {
    id: 12,
    displayName: 'Editor',
  } as import('../../types/api').Integration;
  vi.spyOn(apiClient.integrations, 'get').mockResolvedValue(item);
  const save = vi
    .spyOn(apiClient.integrations, 'update')
    .mockResolvedValueOnce({ ...item, id: 13, displayName: 'Tool' })
    .mockResolvedValue({ ...item, displayName: 'Tool' });
  render(<ReviewPage />);
  lookup('Integration', 'Integration ID');
  const field = await screen.findByLabelText('Integration name');
  expect(field).toHaveValue('Editor');
  const button = screen.getByText('Save integration');
  fireEvent.change(field, { target: { value: 'a'.repeat(129) } });
  fireEvent.click(button);
  expect(screen.getByRole('alert')).toHaveTextContent(/128/);
  expect(field).toHaveFocus();
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: ' Tool ' } });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /could not confirm/i,
  );
  expect(save).toHaveBeenCalledWith(5, 12, { displayName: 'Tool' });
  fireEvent.click(button);
  expect(await screen.findByText('Tool')).toBeVisible();
});
it('confirms a catalog refresh even from an empty snapshot and isolates workspace results', async () => {
  ctx.activeRole = 'OWNER';
  vi.spyOn(apiClient.integrations, 'capabilities').mockResolvedValue([]);
  const refresh = vi
    .spyOn(apiClient.integrations, 'refreshCapabilities')
    .mockRejectedValueOnce(new ApiError(409, 'hidden'))
    .mockResolvedValue([
      {
        id: 1,
        capabilityCode: 'inspect',
        availability: 'observed',
        details: { name: 'hidden' },
      },
    ]);
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  const view = render(<ReviewPage />);
  lookup('Integration capabilities', 'Integration ID');
  const button = await screen.findByText('Refresh capabilities');
  fireEvent.click(button);
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(button).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent(/conflict/i);
  fireEvent.click(button);
  expect(await screen.findByText('inspect')).toBeVisible();
  expect(screen.getByText('observed')).toBeVisible();
  expect(screen.queryByText('hidden')).toBeNull();
  expect(refresh).toHaveBeenCalledWith(5, 12);
  fireEvent.click(button);
  ctx.activeWorkspaceId = 6;
  ctx.activeRole = 'VIEWER';
  view.rerender(<ReviewPage />);
  lookup('Integration capabilities', 'Integration ID');
  expect(await screen.findByText('No matching records.')).toBeVisible();
  expect(screen.queryByText('Refresh capabilities')).toBeNull();
  expect(screen.queryByText('inspect')).toBeNull();
});
it('admin edits a risk rule, preserving the condition unless explicitly replaced', async () => {
  ctx.activeRole = 'ADMIN';
  const changed = { ...risk, id: 12, enabled: true };
  const api = vi
    .spyOn(apiClient, 'request')
    .mockResolvedValueOnce({ ...risk, id: 12 })
    .mockResolvedValueOnce({ ...changed, id: 13 })
    .mockResolvedValueOnce(changed)
    .mockResolvedValueOnce({ ...changed, condition: { action: 'READ' } });
  render(<ReviewPage />);
  lookup('Risk rule details', 'Rule ID');
  const save = await screen.findByText('Save risk rule');
  expect(screen.getByLabelText('Rule name')).toHaveValue(risk.name);
  fireEvent.click(screen.getByLabelText('Enabled'));
  fireEvent.click(save);
  expect(save).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /could not confirm/i,
  );
  fireEvent.click(save);
  await screen.findByText('Risk rule updated.');
  expect(api).toHaveBeenLastCalledWith('/workspaces/5/risk-rules/12', {
    method: 'PATCH',
    body: { enabled: true },
  });
  fill('Condition (JSON object)', '{"action":"READ"}');
  fireEvent.click(save);
  await screen.findByText('Risk rule updated.');
  expect(api).toHaveBeenLastCalledWith('/workspaces/5/risk-rules/12', {
    method: 'PATCH',
    body: { condition: { action: 'READ' } },
  });
});
it('owner confirms soft deletion and requires a positive acknowledgement', async () => {
  ctx.activeRole = 'OWNER';
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  const api = vi
    .spyOn(apiClient, 'request')
    .mockResolvedValueOnce({ ...risk, id: 12 })
    .mockResolvedValueOnce({ deleted: false })
    .mockResolvedValueOnce({ deleted: true });
  render(<ReviewPage />);
  lookup('Risk rule details', 'Rule ID');
  const remove = await screen.findByText('Remove risk rule');
  fireEvent.click(remove);
  expect(api).toHaveBeenCalledTimes(1);
  fireEvent.click(remove);
  expect(remove).toBeDisabled();
  await screen.findByRole('alert');
  fireEvent.click(remove);
  await screen.findByText('Risk rule disabled and removed.');
  expect(screen.queryByText('Save risk rule')).toBeNull();
  expect(api).toHaveBeenLastCalledWith('/workspaces/5/risk-rules/12', {
    method: 'DELETE',
  });
});
it.each(['MEMBER', 'VIEWER'])('%s can only read risk rules', async (role) => {
  ctx.activeRole = role;
  vi.spyOn(apiClient, 'request')
    .mockResolvedValueOnce({ ...risk, id: 12 })
    .mockResolvedValueOnce([]);
  render(<ReviewPage />);
  lookup('Risk rule details', 'Rule ID');
  await screen.findByText(risk.name);
  expect(screen.queryByText('Remove risk rule')).toBeNull();
  expect(screen.queryByText('Save risk rule')).toBeNull();
  fill('Review', 'Risk rules');
  fireEvent.click(screen.getByText('Show results'));
  await screen.findByText('No matching records.');
  expect(screen.queryByText('Create risk rule')).toBeNull();
});
const ctx = { activeWorkspaceId: 5, activeRole: 'VIEWER' };
const risk = {
  name: 'Review writes',
  scoreDelta: 5,
  severity: 'HIGH',
  condition: { action: 'WRITE' },
  enabled: false,
};
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
it('owner creates a disabled risk rule after correcting invalid fields and a conflict', async () => {
  ctx.activeRole = 'OWNER';
  const api = vi
    .spyOn(apiClient, 'request')
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new ApiError(409, 'hidden'))
    .mockResolvedValueOnce({ ...risk, id: 12 });
  render(<ReviewPage />);
  fill('Review', 'Risk rules');
  fireEvent.click(screen.getByText('Show results'));
  await screen.findByText('No matching records.');
  const add = screen.getByText('Create risk rule');
  fill('Rule name', 'x'.repeat(151));
  fireEvent.click(add);
  expect(screen.getByLabelText('Rule name')).toHaveFocus();
  fill('Rule name', ' Review writes ');
  fill('Score change', '1.5');
  fireEvent.click(add);
  expect(screen.getByLabelText('Score change')).toHaveFocus();
  fill('Score change', '5');
  fill('Risk severity', 'HIGH');
  fill('Condition (JSON object)', '[]');
  fireEvent.click(add);
  expect(screen.getByLabelText('Condition (JSON object)')).toHaveFocus();
  expect(api).toHaveBeenCalledTimes(1);
  fill('Condition (JSON object)', JSON.stringify(risk.condition));
  fireEvent.click(add);
  expect(add).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent(/conflict/i);
  fireEvent.click(add);
  expect(await screen.findByText('Risk rule created.')).toBeVisible();
  expect(screen.getByText('Review writes')).toBeVisible();
  expect(api).toHaveBeenLastCalledWith('/workspaces/5/risk-rules', {
    method: 'POST',
    body: risk,
  });
});
vi.mock('../../context/WorkspaceContext', () => ({ useWorkspace: () => ctx }));
afterEach(() => {
  cleanup();
  ctx.activeRole = 'VIEWER';
  ctx.activeWorkspaceId = 5;
  vi.restoreAllMocks();
});
it('limits scope, projects safe fields and clears results on workspace change', async () => {
  const get = vi.spyOn(apiClient, 'request').mockResolvedValue({
    results: {
      events: [{ id: 1, eventType: 'READ_FILE', raw: 'Hidden source' }],
    },
  });
  const view = render(<ReviewPage />);
  expect(screen.queryByText('Audit entry')).toBeNull();
  fireEvent.click(screen.getByText('Show results'));
  expect(get).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Keyword'), {
    target: { value: ' read ' },
  });
  fireEvent.click(screen.getByText('Show results'));
  expect(await screen.findByText('READ_FILE')).toBeVisible();
  expect(screen.queryByText('Hidden source')).toBeNull();
  expect(get).toHaveBeenCalledWith(
    '/workspaces/5/search',
    expect.objectContaining({ query: { q: 'read' } }),
  );
  ctx.activeWorkspaceId = 6;
  view.rerender(<ReviewPage />);
  expect(screen.queryByText('READ_FILE')).toBeNull();
});
it('validates identifiers and displays empty and failed lookups', async () => {
  const get = vi
    .spyOn(apiClient, 'request')
    .mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('private detail'));
  render(<ReviewPage />);
  fireEvent.change(screen.getByLabelText('Review'), {
    target: { value: 'Event decisions' },
  });
  const field = screen.getByLabelText('Event ID');
  fireEvent.change(field, { target: { value: '1/2' } });
  fireEvent.click(screen.getByText('Show results'));
  expect(get).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: '12' } });
  fireEvent.click(screen.getByText('Show results'));
  expect(await screen.findByText('No matching records.')).toBeVisible();
  fireEvent.click(screen.getByText('Show results'));
  expect(await screen.findByText(/Could not load records/)).toBeVisible();
  expect(screen.queryByText('private detail')).toBeNull();
});
