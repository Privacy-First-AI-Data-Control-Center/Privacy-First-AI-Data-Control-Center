import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Alert,
  AuditLog,
  Policy,
  Role,
  SimulatePolicyResponse,
  User,
  WorkspaceMember,
  WorkspaceWithRole,
} from '../../types/api';

const mockUseWorkspace = vi.fn();
const mockUseAuth = vi.fn();

vi.mock('../../context/WorkspaceContext', () => ({
  useWorkspace: () => mockUseWorkspace(),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('../../lib/api', () => ({
  getApiErrorMessage: (err: unknown, fallback = 'An unexpected error occurred') =>
    err instanceof Error ? err.message : fallback,
  apiClient: {
    request: vi.fn().mockResolvedValue([]),
    policies: {
      list: vi.fn(),
      create: vi.fn(),
      get: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      versions: vi.fn(),
      getVersion: vi.fn(),
      activateVersion: vi.fn(),
      test: vi.fn(),
      simulate: vi.fn(),
    },
    alerts: {
      list: vi.fn(),
      create: vi.fn(),
      statistics: vi.fn(),
      acknowledge: vi.fn(),
      resolve: vi.fn(),
      reopen: vi.fn(),
      assign: vi.fn(),
      history: vi.fn(),
    },
    auditLogs: {
      list: vi.fn(),
      get: vi.fn(),
    },
    members: {
      list: vi.fn(),
      add: vi.fn(),
      updateRole: vi.fn(),
      remove: vi.fn(),
    },
    retention: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      preview: vi.fn(),
      run: vi.fn(),
    },
    exports: {
      list: vi.fn(),
      create: vi.fn(),
      cancel: vi.fn(),
      download: vi.fn(),
    },
    deletions: {
      list: vi.fn(),
      create: vi.fn(),
      cancel: vi.fn(),
      verification: vi.fn(),
    },
    auth: {
      updateProfile: vi.fn(),
      changePassword: vi.fn(),
    },
    workspaces: {
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

import { apiClient } from '../../lib/api';
import { AlertsPage } from '../AlertsPage';
import { AuditLogsPage } from '../AuditLogsPage';
import { PoliciesPage } from '../PoliciesPage';
import { SettingsPage } from '../SettingsPage';
import { SimulatorPage } from '../SimulatorPage';

const MOCK_WORKSPACE: WorkspaceWithRole = {
  id: 10,
  name: 'Synthetic Governance Lab',
  workspaceType: 'TEAM',
  workspaceStatus: 'ACTIVE',
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-02T10:00:00.000Z',
  myRole: 'ADMIN',
};

const MOCK_USER: User = {
  id: 101,
  email: 'operator@example.test',
  username: 'synth_operator',
  displayName: 'Synthetic Operator',
  role: 'ADMIN',
};

function setWorkspaceRole(role: Role) {
  mockUseWorkspace.mockReturnValue({
    workspaces: [{ ...MOCK_WORKSPACE, myRole: role }],
    activeWorkspace: { ...MOCK_WORKSPACE, myRole: role },
    activeWorkspaceId: MOCK_WORKSPACE.id,
    activeRole: role,
    isLoading: false,
    error: null,
    selectWorkspace: vi.fn(),
    refreshWorkspaces: vi.fn().mockResolvedValue([]),
    createWorkspace: vi.fn().mockResolvedValue(undefined),
  });
}

beforeEach(() => {
  mockUseAuth.mockReturnValue({
    user: MOCK_USER,
    isLoading: false,
    isAuthenticated: true,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    refreshUser: vi.fn().mockResolvedValue(MOCK_USER),
  });
  setWorkspaceRole('ADMIN');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SimulatorPage', () => {
  it('renders synthetic-only warning, calls apiClient.policies.simulate, and displays BLOCK decision and reasonCode', async () => {
    setWorkspaceRole('VIEWER');

    const simulationResponse: SimulatePolicyResponse = {
      decision: 'BLOCK',
      matchedPolicyId: 7,
      matchedPolicyName: 'Block Secret Environment Reads',
      matchedRuleId: 42,
      reasonCode: 'POLICY_SENSITIVE_DATA_BLOCK',
      categories: ['SENSITIVE_FILE'],
    };

    vi.mocked(apiClient.policies.simulate).mockResolvedValueOnce(
      simulationResponse,
    );

    render(<SimulatorPage />);

    expect(
      screen.getByText(
        /Synthetic Payloads Only — Never enter real API keys, credentials, source code, or production secrets\./i,
      ),
    ).toBeInTheDocument();

    // Click preset to ensure deterministic allowlisted payload
    fireEvent.click(
      screen.getByRole('button', { name: /Protected Secret File Read/i }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Run Simulation/i }));

    await waitFor(() => {
      expect(apiClient.policies.simulate).toHaveBeenCalledWith(10, {
        connector: 'claude-code',
        eventType: 'file.read',
        toolName: 'Read',
        pathClass: 'ENV_FILE',
        categories: ['SENSITIVE_FILE'],
      });
    });

    await waitFor(() => {
      expect(screen.getAllByText('BLOCK').length).toBeGreaterThan(0);
      expect(
        screen.getAllByText('POLICY_SENSITIVE_DATA_BLOCK').length,
      ).toBeGreaterThan(0);
    });
    expect(
      screen.getByText(/Block Secret Environment Reads/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Rule #42')).toBeInTheDocument();
  });
});

describe('AlertsPage', () => {
  const sampleAlerts: Alert[] = [
    {
      id: 501,
      workspaceId: 10,
      riskFindingId: null,
      assignedUserId: null,
      assignedUser: null,
      alertType: 'POLICY_VIOLATION',
      title: 'Synthetic secret file access blocked on workstation',
      severity: 'HIGH',
      status: 'OPEN',
      resolvedAt: null,
      createdAt: '2026-11-29T18:00:00.000Z',
      updatedAt: '2026-11-29T18:00:00.000Z',
    },
  ];

  const sampleStats = {
    total: 1,
    open: 1,
    byStatus: [{ status: 'OPEN', count: 1 }],
    bySeverity: [{ severity: 'HIGH', count: 1 }],
  };

  it('shows Acknowledge and Resolve for MEMBER and invokes apiClient.alerts.acknowledge', async () => {
    setWorkspaceRole('MEMBER');
    vi.mocked(apiClient.alerts.list).mockResolvedValue(sampleAlerts);
    vi.mocked(apiClient.alerts.statistics).mockResolvedValue(
      sampleStats as unknown as Awaited<ReturnType<typeof apiClient.alerts.statistics>>,
    );
    vi.mocked(apiClient.alerts.acknowledge).mockResolvedValue(
      'Alert acknowledged successfully',
    );

    render(<AlertsPage />);

    await waitFor(() => {
      expect(
        screen.getByText('Synthetic secret file access blocked on workstation'),
      ).toBeInTheDocument();
    });

    const ackButton = screen.getByRole('button', { name: 'Acknowledge' });
    const resolveButton = screen.getByRole('button', { name: 'Resolve' });
    expect(ackButton).toBeInTheDocument();
    expect(resolveButton).toBeInTheDocument();
    // MEMBER cannot assign or create alerts
    expect(
      screen.queryByRole('button', { name: /Assign/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Create Alert/i }),
    ).not.toBeInTheDocument();

    // Open acknowledge modal, add note, confirm
    fireEvent.click(ackButton);
    const noteField = screen.getByLabelText(/Triage Note/i);
    fireEvent.change(noteField, {
      target: { value: 'Investigating synthetic trigger' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm Acknowledge' }),
    );

    await waitFor(() => {
      expect(apiClient.alerts.acknowledge).toHaveBeenCalledWith(10, 501, {
        note: 'Investigating synthetic trigger',
      });
    });
  });

  it('hides all mutation buttons and displays ReadOnlyNotice for VIEWER', async () => {
    setWorkspaceRole('VIEWER');
    vi.mocked(apiClient.alerts.list).mockResolvedValue(sampleAlerts);
    vi.mocked(apiClient.alerts.statistics).mockResolvedValue(
      sampleStats as unknown as Awaited<ReturnType<typeof apiClient.alerts.statistics>>,
    );

    render(<AlertsPage />);

    await waitFor(() => {
      expect(
        screen.getByText('Synthetic secret file access blocked on workstation'),
      ).toBeInTheDocument();
    });

    expect(screen.getByRole('note')).toHaveTextContent(/read-only VIEWER/i);
    expect(
      screen.queryByRole('button', { name: /Acknowledge/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Resolve/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Assign/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Reopen/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Create Alert/i }),
    ).not.toBeInTheDocument();
  });
});

describe('PoliciesPage', () => {
  const samplePolicies: Policy[] = [
    {
      id: 11,
      name: 'Prevent Private Key Access',
      description: 'Blocks AI tools from reading synthetic private key fixtures.',
      status: 'ACTIVE',
      priority: 100,
      createdAt: '2026-11-28T10:00:00.000Z',
      updatedAt: '2026-11-29T10:00:00.000Z',
      currentVersion: {
        id: 21,
        versionNumber: 2,
        definitionSnapshot: {},
        createdAt: '2026-11-29T10:00:00.000Z',
        updatedAt: '2026-11-29T10:00:00.000Z',
        policy_rules: [
          {
            id: 301,
            ruleType: 'SENSITIVE_DATA',
            condition: { sensitiveTypes: ['PRIVATE_KEY'] },
            effect: 'BLOCK',
            enabled: true,
            position: 0,
          },
        ],
      },
    },
  ];

  it('shows Create Policy button for ADMIN', async () => {
    setWorkspaceRole('ADMIN');
    vi.mocked(apiClient.policies.list).mockResolvedValue(samplePolicies);

    render(<PoliciesPage />);

    await waitFor(() => {
      expect(
        screen.getByText('Prevent Private Key Access'),
      ).toBeInTheDocument();
    });

    expect(
      screen.getByRole('button', { name: /Create Policy/i }),
    ).toBeInTheDocument();
    expect(screen.getByText('BLOCK')).toBeInTheDocument();
  });

  it('hides Create Policy button and displays ReadOnlyNotice for VIEWER', async () => {
    setWorkspaceRole('VIEWER');
    vi.mocked(apiClient.policies.list).mockResolvedValue(samplePolicies);

    render(<PoliciesPage />);

    await waitFor(() => {
      expect(
        screen.getByText('Prevent Private Key Access'),
      ).toBeInTheDocument();
    });

    expect(
      screen.queryByRole('button', { name: /Create Policy/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(/read-only VIEWER/i);
  });
});

describe('AuditLogsPage & SettingsPage governance safeguards', () => {
  it('blocks AuditLogsPage view fail-closed for MEMBER and loads audit entries for ADMIN', async () => {
    setWorkspaceRole('MEMBER');
    const { rerender } = render(<AuditLogsPage />);
    expect(
      screen.getByText(/Restricted to Workspace OWNER and ADMIN Roles/i),
    ).toBeInTheDocument();
    expect(apiClient.auditLogs.list).not.toHaveBeenCalled();

    setWorkspaceRole('ADMIN');
    const sampleLogs: AuditLog[] = [
      {
        id: 88,
        workspaceId: 10,
        actorUserId: 101,
        actorUser: {
          id: 101,
          username: 'synth_operator',
          displayName: 'Synthetic Operator',
          email: 'operator@example.test',
        },
        actorType: 'USER',
        action: 'ALERT_ACKNOWLEDGED',
        targetType: 'ALERT',
        targetId: '501',
        metadata: { noteLength: 14 },
        requestId: 'req-synthetic-001',
        sourceIpHash: null,
        occurredAt: '2026-11-29T19:00:00.000Z',
      },
    ];
    vi.mocked(apiClient.auditLogs.list).mockResolvedValueOnce(sampleLogs);

    rerender(<AuditLogsPage />);

    await waitFor(() => {
      expect(screen.getByText('ALERT_ACKNOWLEDGED')).toBeInTheDocument();
    });
    expect(screen.getByText('Synthetic Operator')).toBeInTheDocument();
  });

  it('uses member.user.id when updating workspace member roles in SettingsPage', async () => {
    setWorkspaceRole('OWNER');
    const sampleMembers: WorkspaceMember[] = [
      {
        id: 9001, // membership row id differs from user.id
        role: 'MEMBER',
        joinedAt: '2026-11-01T10:00:00.000Z',
        user: {
          id: 202,
          username: 'dev_member',
          displayName: 'Dev Member',
          email: 'dev@example.test',
          role: 'MEMBER',
        },
      },
    ];
    vi.mocked(apiClient.members.list).mockResolvedValue(sampleMembers);
    vi.mocked(apiClient.members.updateRole).mockResolvedValue(
      'updated successfully',
    );

    render(<SettingsPage />);

    await waitFor(() => {
      expect(screen.getByText('Dev Member')).toBeInTheDocument();
    });

    const roleSelect = screen.getByLabelText(/Change role for Dev Member/i);
    fireEvent.change(roleSelect, { target: { value: 'ADMIN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Role' }));

    await waitFor(() => {
      expect(apiClient.members.updateRole).toHaveBeenCalledWith(10, 202, {
        role: 'ADMIN',
      });
    });
  });
});
