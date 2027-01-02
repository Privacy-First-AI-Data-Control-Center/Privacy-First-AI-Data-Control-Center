import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceContextValue } from '../../context/WorkspaceContext';
import type {
  AgentInstallation,
  ConnectorCapability,
  ConnectorType,
  DashboardActivity,
  DashboardAlerts,
  DashboardOverview,
  DashboardPolicyPerformance,
  DashboardRisk,
  DashboardSensitiveData,
  Device,
  EnrollmentCodeResponse,
  EventAttribute,
  EventStatistics,
  EventTimeline,
  Integration,
  PaginatedEventsResponse,
  Role,
  TelemetryEvent,
  WorkspaceWithRole,
} from '../../types/api';

const { mockUseWorkspace, mockApiClient } = vi.hoisted(() => ({
  mockUseWorkspace: vi.fn<() => WorkspaceContextValue>(),
  mockApiClient: {
    request: vi.fn().mockResolvedValue([]),
    dashboard: {
      overview: vi.fn(),
      activity: vi.fn(),
      risk: vi.fn(),
      sensitiveData: vi.fn(),
      alerts: vi.fn(),
      policyPerformance: vi.fn(),
    },
    devices: {
      list: vi.fn(),
      enroll: vi.fn(),
      issueEnrollmentCode: vi.fn(),
      revoke: vi.fn(),
      installations: vi.fn(),
    },
    connectors: {
      list: vi.fn(),
      capabilities: vi.fn(),
    },
    integrations: {
      list: vi.fn(),
      create: vi.fn(),
      test: vi.fn(),
      disconnect: vi.fn(),
      delete: vi.fn(),
    },
    events: {
      list: vi.fn(),
      statistics: vi.fn(),
      get: vi.fn(),
      attributes: vi.fn(),
      timeline: vi.fn(),
      eventTypes: vi.fn(),
    },
  },
}));

vi.mock('../../context/WorkspaceContext', () => ({
  useWorkspace: () => mockUseWorkspace(),
}));

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>();
  return {
    ...actual,
    apiClient: mockApiClient,
  };
});

import { DashboardPage } from '../DashboardPage';
import { DevicesPage } from '../DevicesPage';
import { EventsPage } from '../EventsPage';
import { IntegrationsPage } from '../IntegrationsPage';

function makeWorkspaceContext(role: Role): WorkspaceContextValue {
  const workspace: WorkspaceWithRole = {
    id: 42,
    name: 'SecOps Engineering',
    workspaceType: 'TEAM',
    workspaceStatus: 'ACTIVE',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z',
    myRole: role,
  };

  return {
    workspaces: [workspace],
    activeWorkspace: workspace,
    activeWorkspaceId: workspace.id,
    activeRole: role,
    isLoading: false,
    error: null,
    selectWorkspace: vi.fn(),
    refreshWorkspaces: vi.fn().mockResolvedValue([workspace]),
    createWorkspace: vi.fn().mockResolvedValue(undefined),
  };
}

const SYNTHETIC_OVERVIEW: DashboardOverview = {
  events: {
    total: 1284,
    last24Hours: 96,
    lastEventAt: '2026-11-29T18:30:00.000Z',
  },
  openAlerts: 4,
  openFindings: 11,
  highRiskFindings: 3,
  activeIntegrations: 2,
};

const SYNTHETIC_ACTIVITY: DashboardActivity = {
  recentEvents: [
    {
      id: 101,
      occurredAt: '2026-11-29T18:25:00.000Z',
      deviceId: 'dev-fixture-01',
      severity: 'HIGH',
      summary: 'Blocked read on ENV_FILE category by local guardrail',
      eventType: { code: 'ai.tool.read', category: 'FILE_ACCESS' },
    },
  ],
  last7Days: {
    total: 420,
    perDay: {
      '2026-11-24': 45,
      '2026-11-25': 72,
      '2026-11-26': 60,
      '2026-11-27': 81,
      '2026-11-28': 66,
      '2026-11-29': 96,
    },
    perCategory: {
      FILE_ACCESS: 250,
      COMMAND_EXECUTION: 170,
    },
  },
};

const SYNTHETIC_RISK: DashboardRisk = {
  total: 11,
  averageScore: 68.5,
  bySeverity: { HIGH: 3, MEDIUM: 8 },
  topRisks: [
    {
      id: 501,
      riskScore: 92,
      severity: 'CRITICAL',
      explanation: 'Protected ENV_FILE access denied locally',
      createdAt: '2026-11-29T18:20:00.000Z',
    },
  ],
};

const SYNTHETIC_SENSITIVE_DATA: DashboardSensitiveData = {
  totalFindings: 11,
  byType: { ENV_SECRET_CLASS: 6, SSH_KEY_CLASS: 5 },
  byStatus: { OPEN: 11 },
};

const SYNTHETIC_ALERTS: DashboardAlerts = {
  total: 9,
  byStatus: { open: 4, acknowledged: 2, resolved: 3 },
  bySeverity: { critical: 1, high: 3, medium: 3, low: 2, info: 0 },
  recentOpen: [],
};

const SYNTHETIC_POLICY_PERF: DashboardPolicyPerformance = {
  totalDecisions: 200,
  byDecision: {
    ALLOW: 140,
    WARN: 22,
    REQUIRE_APPROVAL: 8,
    REDACT: 10,
    BLOCK: 20,
  },
  averageLatencyMs: 2.4,
};

const SYNTHETIC_EVENT_STATS: EventStatistics = {
  totalEvents: 1284,
  byCategory: [
    { category: 'FILE_ACCESS', count: 780 },
    { category: 'COMMAND_EXECUTION', count: 504 },
  ],
  bySeverity: [
    { severity: 'HIGH', count: 18 },
    { severity: 'MEDIUM', count: 64 },
    { severity: 'INFO', count: 1202 },
  ],
};

const SYNTHETIC_DEVICES: Device[] = [
  {
    id: 7,
    deviceName: 'Synth Dev Laptop',
    platform: 'linux',
    osVersion: 'Ubuntu 24.04',
    hostName: 'synth-workstation-01',
    deviceStatus: 'ACTIVE',
    lastSeenAt: '2026-11-29T19:00:00.000Z',
    createdAt: '2026-11-10T10:00:00.000Z',
    updatedAt: '2026-11-29T19:00:00.000Z',
  },
  {
    id: 8,
    deviceName: 'Retired Test Box',
    platform: 'darwin',
    osVersion: 'macOS 15.1',
    hostName: 'synth-mac-02',
    deviceStatus: 'REVOKED',
    lastSeenAt: '2026-11-20T12:00:00.000Z',
    revokedAt: '2026-11-21T12:00:00.000Z',
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-21T12:00:00.000Z',
  },
];

const SYNTHETIC_INSTALLATIONS: AgentInstallation[] = [
  {
    id: 99,
    installationId: 'inst-synth-device-7-alpha',
    agentVersion: '1.2.0',
    agentStatus: 'ACTIVE',
    installedAt: '2026-11-10T10:05:00.000Z',
    lastHeartbeatAt: '2026-11-29T19:40:00.000Z',
  },
];

const SYNTHETIC_ENROLLMENT_CODE: EnrollmentCodeResponse = {
  enrollmentToken: 'pfai_enroll_synthetic_fixture_token_9876543210',
  expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  deviceId: 7,
  workspaceId: 42,
};

const SYNTHETIC_EVENTS: TelemetryEvent[] = [
  {
    id: 1,
    eventId: 'evt-synth-001',
    deviceId: 'dev-fixture-01',
    occurredAt: '2026-11-29T19:00:00.000Z',
    receivedAt: '2026-11-29T19:00:00.015Z',
    severity: 'HIGH',
    confidence: 'HIGH',
    summary: 'PreToolUse denied protected ENV_FILE access locally',
    schemaVersion: '2.0',
    createdAt: '2026-11-29T19:00:00.020Z',
    eventType: { id: 1, code: 'ai.tool.read', category: 'FILE_ACCESS' },
    eventSource: { id: 1, sourceKind: 'local-agent', sourceVersion: '1.2.0' },
  },
  {
    id: 2,
    eventId: 'evt-synth-002',
    deviceId: 'dev-fixture-02',
    occurredAt: '2026-11-29T18:50:00.000Z',
    receivedAt: '2026-11-29T18:50:00.010Z',
    severity: 'INFO',
    confidence: 'HIGH',
    summary: 'Allowed SOURCE_FILE read by Claude Code',
    schemaVersion: '2.0',
    createdAt: '2026-11-29T18:50:00.012Z',
    eventType: { id: 1, code: 'ai.tool.read', category: 'FILE_ACCESS' },
  },
];

const SYNTHETIC_ATTRIBUTES: EventAttribute[] = [
  {
    id: 10,
    attributeKey: 'pathClass',
    valueType: 'STRING',
    stringValue: 'ENV_FILE',
    isSensitive: true,
    isRedacted: false,
  },
  {
    id: 11,
    attributeKey: 'policyDecision',
    valueType: 'STRING',
    stringValue: 'BLOCK',
    isSensitive: false,
    isRedacted: false,
  },
  {
    id: 12,
    attributeKey: 'reasonCode',
    valueType: 'STRING',
    stringValue: 'SENSITIVE_FILE_DENIED',
    isSensitive: false,
    isRedacted: false,
  },
  {
    id: 13,
    attributeKey: 'redactionCount',
    valueType: 'NUMBER',
    numericValue: 2,
    isSensitive: false,
    isRedacted: true,
  },
];

const SYNTHETIC_TIMELINE: EventTimeline = {
  eventId: 'evt-synth-001',
  occurredAt: '2026-11-29T19:00:00.000Z',
  receivedAt: '2026-11-29T19:00:00.015Z',
  latencyMs: 15,
  schemaVersion: '2.0',
};

const SYNTHETIC_CONNECTORS: ConnectorType[] = [
  {
    id: 1,
    slug: 'claude-code',
    displayName: 'Claude Code',
    vendor: 'Anthropic',
  },
  {
    id: 2,
    slug: 'cursor',
    displayName: 'Cursor',
    vendor: 'Anysphere',
  },
];

const SYNTHETIC_INTEGRATIONS: Integration[] = [
  {
    id: 55,
    displayName: 'Core Team Claude Code',
    deviceId: 'dev-fixture-01',
    version: '1.2.0',
    status: 'ACTIVE',
    connectedAt: '2026-11-29T18:00:00.000Z',
    createdAt: '2026-11-15T00:00:00.000Z',
    updatedAt: '2026-11-29T18:00:00.000Z',
    connectorType: SYNTHETIC_CONNECTORS[0],
  },
];

const SYNTHETIC_CAPABILITIES: ConnectorCapability[] = [
  {
    id: 1,
    capabilityKey: 'pre_tool_use_deny',
    name: 'PreToolUse Deny Hook',
    supported: true,
    description: 'Synchronously blocks policy-violating tool invocations locally.',
  },
];

describe('Operations & Monitoring Pages', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockApiClient.dashboard.overview.mockResolvedValue(SYNTHETIC_OVERVIEW);
    mockApiClient.dashboard.activity.mockResolvedValue(SYNTHETIC_ACTIVITY);
    mockApiClient.dashboard.risk.mockResolvedValue(SYNTHETIC_RISK);
    mockApiClient.dashboard.sensitiveData.mockResolvedValue(SYNTHETIC_SENSITIVE_DATA);
    mockApiClient.dashboard.alerts.mockResolvedValue(SYNTHETIC_ALERTS);
    mockApiClient.dashboard.policyPerformance.mockResolvedValue(SYNTHETIC_POLICY_PERF);

    mockApiClient.devices.list.mockResolvedValue(SYNTHETIC_DEVICES);
    mockApiClient.devices.installations.mockResolvedValue(SYNTHETIC_INSTALLATIONS);
    mockApiClient.devices.issueEnrollmentCode.mockResolvedValue(SYNTHETIC_ENROLLMENT_CODE);
    mockApiClient.devices.revoke.mockResolvedValue('Device revoked');

    mockApiClient.connectors.list.mockResolvedValue(SYNTHETIC_CONNECTORS);
    mockApiClient.connectors.capabilities.mockResolvedValue(SYNTHETIC_CAPABILITIES);
    mockApiClient.integrations.list.mockResolvedValue(SYNTHETIC_INTEGRATIONS);
    mockApiClient.integrations.test.mockResolvedValue({
      integrationId: 55,
      reachable: true,
      latencyMs: 12,
      capabilitiesCount: 4,
    });

    const paginatedEvents: PaginatedEventsResponse = {
      data: SYNTHETIC_EVENTS,
      meta: { total: 2, page: 1, limit: 20, totalPages: 1 },
    };
    mockApiClient.events.list.mockResolvedValue(paginatedEvents);
    mockApiClient.events.statistics.mockResolvedValue(SYNTHETIC_EVENT_STATS);
    mockApiClient.events.eventTypes.mockResolvedValue([
      { id: 1, code: 'ai.tool.read', category: 'FILE_ACCESS' },
    ]);
    mockApiClient.events.get.mockResolvedValue(SYNTHETIC_EVENTS[0]);
    mockApiClient.events.attributes.mockResolvedValue(SYNTHETIC_ATTRIBUTES);
    mockApiClient.events.timeline.mockResolvedValue(SYNTHETIC_TIMELINE);
  });

  describe('DashboardPage', () => {
    it('renders KPIs, policy breakdown, and recent safe events from mocked apiClient', async () => {
      mockUseWorkspace.mockReturnValue(makeWorkspaceContext('ADMIN'));

      render(
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('1,284')).toBeInTheDocument();
      expect(screen.getByText('96 in last 24h')).toBeInTheDocument();
      expect(screen.getByText('3 high-risk')).toBeInTheDocument();
      expect(screen.getByText('2.4 ms')).toBeInTheDocument();
      expect(
        screen.getByText('Blocked read on ENV_FILE category by local guardrail'),
      ).toBeInTheDocument();
      expect(
        screen.getByText('Protected ENV_FILE access denied locally'),
      ).toBeInTheDocument();
      expect(screen.getByText('REQUIRE APPROVAL')).toBeInTheDocument();
      expect(screen.queryByRole('note')).not.toBeInTheDocument();
    });

    it('degrades gracefully when one dashboard endpoint fails and shows ReadOnlyNotice for VIEWER', async () => {
      mockUseWorkspace.mockReturnValue(makeWorkspaceContext('VIEWER'));
      mockApiClient.dashboard.risk.mockRejectedValueOnce(new Error('Risk service timeout'));

      render(
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('1,284')).toBeInTheDocument();
      expect(screen.getByRole('note')).toHaveTextContent(/read-only VIEWER/i);
      expect(screen.getByRole('alert')).toHaveTextContent(/Partial telemetry degradation/i);
      expect(screen.getByRole('alert')).toHaveTextContent(/Risk Findings/i);
    });
  });

  describe('DevicesPage', () => {
    it('shows Enroll, Issue Code, and Revoke controls for ADMIN and opens One-Time Enrollment Code modal', async () => {
      mockUseWorkspace.mockReturnValue(makeWorkspaceContext('ADMIN'));

      render(
        <MemoryRouter>
          <DevicesPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('Synth Dev Laptop')).toBeInTheDocument();
      expect(screen.queryByRole('button',{name:/Enroll Device/i})).not.toBeInTheDocument();
      fireEvent.click(screen.getByText('Advanced recovery'));
      expect(screen.getByRole('button', { name: /Enroll Device/i })).toBeInTheDocument();

      const issueButtons = screen.getAllByRole('button', { name: /Issue Code/i });
      const revokeButtons = screen.getAllByRole('button', { name: /Revoke/i });
      expect(issueButtons.length).toBeGreaterThan(0);
      expect(revokeButtons.length).toBeGreaterThan(0);

      // Open One-Time Enrollment Code modal for active device #7
      fireEvent.click(issueButtons[0]);

      await waitFor(() => {
        expect(mockApiClient.devices.issueEnrollmentCode).toHaveBeenCalledWith(42, 7);
      });

      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByTestId('enrollment-token-value'),
      ).toHaveTextContent('pfai_enroll_synthetic_fixture_token_9876543210');
      expect(
        within(dialog).getByText(/expires in 15 minutes and is never shown again/i),
      ).toBeInTheDocument();

      expect(dialog).not.toHaveTextContent(/curl|export AGENT_/i);
      // Closing wipes the token modal
      fireEvent.click(within(dialog).getByRole('button', { name: /I Have Saved This Code/i }));
      expect(screen.queryByTestId('enrollment-token-value')).not.toBeInTheDocument();
    });

    it('opens Installations & Details modal showing AgentInstallations when clicking a device', async () => {
      mockUseWorkspace.mockReturnValue(makeWorkspaceContext('OWNER'));

      render(
        <MemoryRouter>
          <DevicesPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('Synth Dev Laptop')).toBeInTheDocument();
      fireEvent.click(screen.getByText('Synth Dev Laptop'));

      await waitFor(() => {
        expect(mockApiClient.devices.installations).toHaveBeenCalledWith(42, 7);
      });

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('inst-synth-device-7-alpha')).toBeInTheDocument();
      expect(within(dialog).getByText('v1.2.0')).toBeInTheDocument();
    });

    it('enrolls a device from { message, device } response and offers immediate Generate Enrollment Code', async () => {
      mockUseWorkspace.mockReturnValue(makeWorkspaceContext('OWNER'));
      const enrolledDevice: Device = {
        id: 19,
        deviceName: 'New Synth Workstation',
        platform: 'linux',
        osVersion: 'Debian 12',
        hostName: 'synth-box-19',
        deviceStatus: 'PENDING',
        lastSeenAt: '2026-11-29T19:55:00.000Z',
        createdAt: '2026-11-29T19:55:00.000Z',
        updatedAt: '2026-11-29T19:55:00.000Z',
      };
      mockApiClient.devices.enroll.mockResolvedValueOnce({
        message: 'Device enrolled',
        device: enrolledDevice,
      });
      mockApiClient.devices.issueEnrollmentCode.mockResolvedValueOnce({
        enrollmentToken: 'pfai_enroll_synthetic_newly_enrolled_0019',
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        deviceId: 19,
        workspaceId: 42,
      });

      render(
        <MemoryRouter>
          <DevicesPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('Synth Dev Laptop')).toBeInTheDocument();
      fireEvent.click(screen.getByText('Advanced recovery'));
      fireEvent.click(screen.getByRole('button', { name: /Enroll Device/i }));

      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText(/Device Name/i), {
        target: { value: 'New Synth Workstation' },
      });
      fireEvent.change(within(dialog).getByLabelText(/OS Version/i), {
        target: { value: 'Debian 12' },
      });
      fireEvent.change(within(dialog).getByLabelText(/Hostname/i), {
        target: { value: 'synth-box-19' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: /^Enroll Device$/i }));

      await waitFor(() => {
        expect(mockApiClient.devices.enroll).toHaveBeenCalledWith(42, {
          deviceName: 'New Synth Workstation',
          platform: 'linux',
          osVersion: 'Debian 12',
          hostName: 'synth-box-19',
        });
      });

      const genBtn = await screen.findByRole('button', {
        name: /Generate Enrollment Code/i,
      });
      fireEvent.click(genBtn);

      await waitFor(() => {
        expect(mockApiClient.devices.issueEnrollmentCode).toHaveBeenCalledWith(42, 19);
      });
      expect(await screen.findByTestId('enrollment-token-value')).toHaveTextContent(
        'pfai_enroll_synthetic_newly_enrolled_0019',
      );
    });

    it('hides mutation actions (Enroll, Issue Code, Revoke) and shows ReadOnlyNotice for VIEWER', async () => {
      mockUseWorkspace.mockReturnValue(makeWorkspaceContext('VIEWER'));

      render(
        <MemoryRouter>
          <DevicesPage />
        </MemoryRouter>,
      );

      expect(mockApiClient.devices.list).not.toHaveBeenCalled();
      expect(screen.queryByText('Synth Dev Laptop')).not.toBeInTheDocument();
      expect(screen.getByRole('note')).toHaveTextContent(/read-only VIEWER/i);
      expect(screen.queryByRole('button', { name: /Enroll Device/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Issue Code/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Revoke$/i })).not.toBeInTheDocument();

      expect(screen.queryByRole('button', { name: /Installations/i })).not.toBeInTheDocument();
    });
  });

  describe('EventsPage', () => {
    it('renders zero-leak guarantee banner, filters by severity, and opens Event Detail modal with safe attributes and timeline', async () => {
      mockUseWorkspace.mockReturnValue(makeWorkspaceContext('MEMBER'));

      render(
        <MemoryRouter>
          <EventsPage />
        </MemoryRouter>,
      );

      expect(
        await screen.findByText(/Metadata-only view: raw prompts, source code, file paths/i),
      ).toBeInTheDocument();
      expect(
        screen.getByText('PreToolUse denied protected ENV_FILE access locally'),
      ).toBeInTheDocument();

      // Apply severity filter
      const severitySelect = screen.getByLabelText('Severity');
      fireEvent.change(severitySelect, { target: { value: 'HIGH' } });

      await waitFor(() => {
        expect(mockApiClient.events.list).toHaveBeenCalledWith(
          42,
          expect.objectContaining({ severity: 'HIGH', page: 1 }),
        );
      });

      // Open Event Detail Modal
      const inspectButtons = screen.getAllByRole('button', { name: /Inspect/i });
      fireEvent.click(inspectButtons[0]);

      await waitFor(() => {
        expect(mockApiClient.events.get).toHaveBeenCalledWith(42, 'evt-synth-001');
        expect(mockApiClient.events.attributes).toHaveBeenCalledWith(42, 'evt-synth-001');
        expect(mockApiClient.events.timeline).toHaveBeenCalledWith(42, 'evt-synth-001');
      });

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('ENV_FILE')).toBeInTheDocument();
      expect(within(dialog).getByText('SENSITIVE_FILE_DENIED')).toBeInTheDocument();
      expect(within(dialog).getByText('BLOCK')).toBeInTheDocument();
      expect(within(dialog).getByText('15 ms')).toBeInTheDocument();
      expect(within(dialog).getByText('2.0')).toBeInTheDocument();
    });
  });

  describe('IntegrationsPage', () => {
    it('renders configured integrations, supports Test Connection & lazy capabilities, and displays capability matrix + limitations', async () => {
      mockUseWorkspace.mockReturnValue(makeWorkspaceContext('ADMIN'));

      render(
        <MemoryRouter>
          <IntegrationsPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('Core Team Claude Code')).toBeInTheDocument();
      expect(screen.getByText('PreToolUse adapter')).toBeInTheDocument();
      expect(screen.getByText('Gemini CLI')).toBeInTheDocument();
      expect(screen.getByText(/Browser AI tools/i)).toBeInTheDocument();
      expect(screen.getByText(/Same-user OS privileges/i)).toBeInTheDocument();

      // Test Connection inline result badge
      fireEvent.click(screen.getByRole('button', { name: /Test Connection/i }));
      expect(await screen.findByText(/Connection Healthy/i)).toBeInTheDocument();

      // Lazy connector capabilities query
      const capButtons = screen.getAllByRole('button', { name: /Capabilities/i });
      fireEvent.click(capButtons[0]);
      await waitFor(() => {
        expect(mockApiClient.connectors.capabilities).toHaveBeenCalledWith(1);
      });
      expect(await screen.findByText('PreToolUse Deny Hook')).toBeInTheDocument();
    });

    it('hides integration mutations for VIEWER', async () => {
      mockUseWorkspace.mockReturnValue(makeWorkspaceContext('VIEWER'));

      render(
        <MemoryRouter>
          <IntegrationsPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('Core Team Claude Code')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Add Integration/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Test Connection/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Disconnect$/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Delete Core Team Claude Code/i })).not.toBeInTheDocument();
    });
  });
});
