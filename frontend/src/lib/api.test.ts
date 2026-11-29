import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiClient, onUnauthorized, tokenStorage } from './api';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('apiClient security & route contracts', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    tokenStorage.clear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    tokenStorage.clear();
  });

  it('uses exact singular/plural backend route paths', async () => {
    tokenStorage.setTokens('synthetic-access-token', 'synthetic-refresh-token');
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse([])));

    await apiClient.dashboard.overview(7);
    await apiClient.members.list(7);
    await apiClient.alerts.list(7);
    await apiClient.auditLogs.list(7);
    await apiClient.retention.list(7);
    await apiClient.exports.list(7);
    await apiClient.deletions.list(7);
    await apiClient.devices.list(7);
    await apiClient.integrations.list(7);
    await apiClient.policies.list(7);
    await apiClient.policies.simulate(7, { eventType: 'ai.tool.read' });
    await apiClient.events.list(7);
    await apiClient.connectors.list();

    const calledUrls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(calledUrls).toEqual([
      '/api/v1/workspace/7/dashboard/overview',
      '/api/v1/workspace/7/members',
      '/api/v1/workspace/7/alerts',
      '/api/v1/workspace/7/audit-logs',
      '/api/v1/workspace/7/retention-settings',
      '/api/v1/workspace/7/exports',
      '/api/v1/workspace/7/deletion-requests',
      '/api/v1/workspaces/7/devices',
      '/api/v1/workspaces/7/integrations',
      '/api/v1/workspaces/7/policy',
      '/api/v1/workspaces/7/policy/simulate',
      '/api/v1/workspaces/7/events',
      '/api/v1/connectors',
    ]);
  });

  it('retries once after refreshing session tokens on 401', async () => {
    tokenStorage.setTokens('expired-access-token', 'valid-refresh-token');

    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ success: false, statusCode: 401, error: 'Unauthorized', message: 'Expired' }, 401),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          accessToken: 'fresh-access-token',
          refreshToken: 'fresh-refresh-token',
        }),
      )
      .mockResolvedValueOnce(jsonResponse([{ id: 1, name: 'SecOps' }]));

    const result = await apiClient.workspaces.listMine();
    expect(result).toHaveLength(1);
    expect(tokenStorage.getAccessToken()).toBe('fresh-access-token');
    expect(tokenStorage.getRefreshToken()).toBe('fresh-refresh-token');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('clears session tokens and notifies listeners if 401 refresh fails', async () => {
    tokenStorage.setTokens('expired-access-token', 'revoked-refresh-token');
    const listener = vi.fn();
    const unsub = onUnauthorized(listener);

    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ success: false, statusCode: 401, error: 'Unauthorized', message: 'Expired' }, 401),
      )
      .mockResolvedValueOnce(
        jsonResponse({ success: false, statusCode: 401, error: 'Unauthorized', message: 'Revoked' }, 401),
      );

    await expect(apiClient.workspaces.listMine()).rejects.toBeInstanceOf(ApiError);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(tokenStorage.getAccessToken()).toBeNull();
    expect(tokenStorage.getRefreshToken()).toBeNull();
    unsub();
  });

  it('falls back from GET /auth/me to GET /user/me when /auth/me returns 404', async () => {
    tokenStorage.setTokens('synthetic-access-token');

    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ success: false, statusCode: 404, error: 'Not Found', message: 'Cannot GET /api/v1/auth/me' }, 404),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: 42,
          username: 'synthetic_op',
          email: 'op@example.test',
          displayName: 'Synthetic Operator',
          role: 'MEMBER',
        }),
      );

    const me = await apiClient.auth.me();
    expect(me.id).toBe(42);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      '/api/v1/auth/me',
      '/api/v1/user/me',
    ]);
  });

  it('treats plain-string login failure responses as 401 ApiError without saving tokens', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('Incorrect Password', {
        status: 201,
        headers: { 'Content-Type': 'text/plain' },
      }),
    );

    await expect(
      apiClient.auth.login({ userId: 'synthetic_user', password: 'wrong-fixture-password' }),
    ).rejects.toMatchObject({
      statusCode: 401,
      message: 'Incorrect Password',
    });
    expect(tokenStorage.getAccessToken()).toBeNull();
  });
});
