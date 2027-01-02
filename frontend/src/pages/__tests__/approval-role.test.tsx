import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ApprovalsPage } from '../ApprovalsPage';

const workspace = vi.hoisted(() => ({ activeWorkspace: { id: 5, name: 'QA' }, activeRole: 'OWNER' }));
vi.mock('../../context/WorkspaceContext', () => ({ useWorkspace: () => workspace }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('drops old pending actions when permission is lost and restored', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json([{
    id: 'old', tool: 'codex', action: 'Read', deviceId: '7', version: 'v1', status: 'pending',
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString(),
  }])).mockResolvedValueOnce(Response.json([]));
  vi.stubGlobal('fetch', fetcher);
  const view = render(<ApprovalsPage />);
  expect(await screen.findByText('Approve once')).toBeVisible();
  for (const role of ['MEMBER', 'VIEWER']) {
    workspace.activeRole = role;
    view.rerender(<ApprovalsPage />);
    expect(screen.getByText(/require an owner or administrator/)).toBeVisible();
    expect(screen.queryByText(/Request old/)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
  workspace.activeRole = 'ADMIN';
  view.rerender(<ApprovalsPage />);
  expect(screen.queryByText('Approve once')).toBeNull();
  expect(await screen.findByText(/No requests/)).toBeVisible();
});
