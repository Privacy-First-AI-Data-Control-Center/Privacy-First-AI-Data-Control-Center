import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EventsPage } from '../EventsPage';
import { AuditLogsPage } from '../AuditLogsPage';

const { events, audit, workspace } = vi.hoisted(() => ({ workspace: { id: 7 }, events: vi.fn(), audit: vi.fn() }));
vi.mock('../../context/WorkspaceContext', () => ({
  useWorkspace: () => ({ activeWorkspaceId: workspace.id, activeWorkspace: { name: 'Test' }, activeRole: 'ADMIN' }),
}));
vi.mock('../../lib/api', () => ({
  getApiErrorMessage: (_: unknown, fallback: string) => fallback,
  apiClient: {
    events: { list: events, statistics: async () => null, eventTypes: async () => [] },
    auditLogs: { list: audit },
  },
}));

beforeEach(() => {
  workspace.id = 7;
  vi.useFakeTimers();
  events.mockReset().mockResolvedValue({ data: [], meta: { page: 1, total: 0, totalPages: 0 } });
  audit.mockReset().mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); });

const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('debounces event type and device queries, returning to the first server page once', async () => {
  events.mockResolvedValueOnce({ data: [], meta: { page: 1, total: 30, totalPages: 2 } });
  render(<MemoryRouter><EventsPage /></MemoryRouter>);
  await tick();
  fireEvent.click(screen.getByText('Next'));
  await tick();
  expect(events).toHaveBeenLastCalledWith(7, { page: 2, limit: 20 });
  change('Action / event type', 'ai');
  await tick(150);
  change('Action / event type', 'ai.read ');
  change('Device ID', ' dev-1');
  await tick(250);
  expect(events).toHaveBeenCalledTimes(2);
  await tick(50);
  expect(events).toHaveBeenCalledTimes(3);
  expect(events).toHaveBeenLastCalledWith(7, { page: 1, limit: 20, eventType: 'ai.read', deviceId: 'dev-1' });
});
const logs = Array.from({ length: 21 }, (_, id) => ({
  id, action: `ACTION_${id}`, actorType: 'SYSTEM', targetType: 'DEVICE', occurredAt: '2025-01-01T00:00:00Z',
}));

it('pages the audit array locally and debounces exact server filters without sending page parameters', async () => {
  audit.mockResolvedValue(logs);
  render(<AuditLogsPage />);
  await tick();
  expect(screen.queryByText('ACTION_20')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Next'));
  expect(screen.getByText('ACTION_20')).toBeInTheDocument();
  expect(screen.getByText('Next')).toBeDisabled();
  change('Action', ' A');
  change('Action', ' ACTION_1');
  change('Target Type', 'DEVICE ');
  await tick(299);
  expect(audit).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(audit).toHaveBeenLastCalledWith(7, { action: 'ACTION_1', targetType: 'DEVICE' });
  expect(screen.getByText('Previous')).toBeDisabled();
  change('Action', 'NEXT');
  fireEvent.click(screen.getByText('Apply'));
  expect(audit).toHaveBeenLastCalledWith(7, { action: 'NEXT', targetType: 'DEVICE' });
  change('Action', 'CANCEL');
  fireEvent.click(screen.getByText('Reset'));
  await tick(500);
  expect(audit).toHaveBeenCalledTimes(4);
  expect(audit).toHaveBeenLastCalledWith(7, {});
});
it.each([
  ['events', EventsPage, events, 'No sanitized events recorded yet'],
  ['audit logs', AuditLogsPage, audit, 'No audit log entries found'],
] as const)('announces %s loading, failure and successful empty retry separately', async (name, Page, list, empty) => {
  list.mockRejectedValueOnce(new Error('Unavailable'));
  render(<MemoryRouter><Page /></MemoryRouter>);
  expect(screen.queryByRole('status')).toHaveTextContent(`Loading ${name}`);
  await tick();
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to load');
  expect(screen.queryByText(empty)).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Retry'));
  expect(screen.getByRole('status')).toHaveTextContent(`Loading ${name}`);
  await tick();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent(empty);
});
it('filters the current events page by outcome without fetching page one', async () => {
  const row = { eventId: 'event', severity: 'INFO', summary: 'Example event', occurredAt: '2025-01-01T00:00:00Z', attributes: [] };
  events.mockResolvedValueOnce({ data: [row], meta: { page: 1, total: 21, totalPages: 2 } })
    .mockResolvedValueOnce({ data: [row], meta: { page: 2, total: 21, totalPages: 2 } });
  render(<MemoryRouter><EventsPage /></MemoryRouter>);
  await tick();
  fireEvent.click(screen.getByText('Next'));
  await tick();
  expect(screen.getByText('Example event')).toBeInTheDocument();
  change('Outcome or decision', 'BLOCK');
  await tick(500);
  expect(events).toHaveBeenCalledTimes(2);
  expect(screen.getByText('No matches on this page')).toBeInTheDocument();
  expect(screen.getByText('Page 2 / 2')).toBeInTheDocument();
  change('Outcome or decision', '');
  expect(screen.getByText('Example event')).toBeInTheDocument();
});
it('discards pending event filters when the workspace changes', async () => {
  const view = render(<MemoryRouter><EventsPage /></MemoryRouter>);
  await tick();
  change('Device ID', 'old-device');
  workspace.id = 8;
  view.rerender(<MemoryRouter><EventsPage /></MemoryRouter>);
  await tick(500);
  expect(events).toHaveBeenLastCalledWith(8, { page: 1, limit: 20 });
  expect(screen.getByLabelText('Device ID')).toHaveValue('');
});
