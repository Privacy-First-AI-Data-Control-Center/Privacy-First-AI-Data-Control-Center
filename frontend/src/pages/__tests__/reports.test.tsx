import {
  render,
  fireEvent,
  screen,
  cleanup,
  waitFor,
} from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { apiClient } from '../../lib/api';
import { ReportsPage } from '../ReportsPage';
const context = { activeWorkspaceId: 7, activeRole: 'ADMIN' };
vi.mock('../../context/WorkspaceContext', () => ({
  useWorkspace: () => context,
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  context.activeRole = 'ADMIN';
});
const item = {
  id: 3,
  title: 'Quality',
  definition: { reportType: 'ACTIVITY_SUMMARY', format: 'JSON' },
} as const;
it('validates and submits the nested NestJS definition', async () => {
  vi.spyOn(apiClient.reports, 'list').mockResolvedValue([]);
  const save = vi.spyOn(apiClient.reports, 'create').mockResolvedValue(item);
  render(<ReportsPage />);
  fireEvent.click(await screen.findByText('Create report'));
  expect(await screen.findByText(/Enter a title/)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Title'), {
    target: { value: '  Quality  ' },
  });
  fireEvent.change(screen.getByLabelText('Type'), {
    target: { value: 'ACTIVITY_SUMMARY' },
  });
  fireEvent.click(screen.getByText('Create report'));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(7, {
      title: 'Quality',
      definition: item.definition,
    }),
  );
});
it('keeps viewer history readable, blocks mutations and pending downloads', async () => {
  context.activeRole = 'VIEWER';
  vi.spyOn(apiClient.reports, 'list').mockResolvedValue([item]);
  vi.spyOn(apiClient.reports, 'get').mockResolvedValue(item);
  vi.spyOn(apiClient.reports, 'listRuns').mockResolvedValue([
    { id: 2, status: 'PENDING', createdAt: '2026-12-01' },
  ]);
  render(<ReportsPage />);
  fireEvent.click(await screen.findByText('Quality'));
  expect(await screen.findByText(/PENDING/)).toBeVisible();
  expect(
    screen.queryByText(/Create report|Run now|Download|Delete|Edit/),
  ).toBeNull();
});
