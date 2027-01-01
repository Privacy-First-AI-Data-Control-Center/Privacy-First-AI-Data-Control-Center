import { Presence } from '../components/Presence';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Blocks,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unplug,
  XCircle,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime, formatNumber, formatRelativeTime } from '../lib/format';
import { hasPermission } from '../lib/rbac';
import type {
  ConnectorCapability,
  ConnectorType,
  Integration,
  IntegrationStatus,
  IntegrationTestResult,
} from '../types/api';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingState,
  Modal,
  ReadOnlyNotice,
  RoleGate,
  StatusBadge,
  TableSkeleton,
} from '../components/ui';

type IntegrationStatusFilter = 'ALL' | IntegrationStatus;

const STATUS_FILTERS: readonly IntegrationStatusFilter[] = [
  'ALL',
  'ACTIVE',
  'PENDING',
  'DISCONNECTED',
  'ERROR',
];

interface CapabilityMatrixRow {
  slug: string;
  name: string;
  verificationBadge: string;
  verifiedPrimary?: boolean;
  preActionHook: { label: string; variant: 'success' | 'info' };
  denyAction: { label: string; variant: 'success' | 'info' };
  rewriteInput: { label: string; detail: string };
  observeResult: string;
  offlineEnforcement: string;
}

const VERIFIED_CONNECTOR_MATRIX: readonly CapabilityMatrixRow[] = [
  {
    slug: 'claude-code',
    name: 'Claude Code',
    verificationBadge: 'PreToolUse adapter',

    preActionHook: { label: 'PreToolUse', variant: 'info' },
    denyAction: { label: 'Deny response available', variant: 'info' },
    rewriteInput: {
      label: 'Fail-closed (Disabled)',
      detail: 'Defaults to BLOCK unless client rewrite is explicitly verified',
    },
    observeResult: 'Supported (PostToolUse sanitized metadata)',
    offlineEnforcement: 'Local cache when connected to hook',
  },
  {
    slug: 'cursor',
    name: 'Cursor',
    verificationBadge: 'Local Adapter',
    preActionHook: { label: 'Pre-action adapter', variant: 'info' },
    denyAction: { label: 'Supported (Fail-closed BLOCK)', variant: 'info' },
    rewriteInput: {
      label: 'Fail-closed (Disabled)',
      detail: 'Defaults to BLOCK unless client rewrite is explicitly verified',
    },
    observeResult: 'Supported (Sanitized metadata)',
    offlineEnforcement: 'Supported (Local policy cache + SQLite queue)',
  },
  {
    slug: 'antigravity',
    name: 'Antigravity',
    verificationBadge: 'Local Adapter',
    preActionHook: { label: 'Pre-action adapter', variant: 'info' },
    denyAction: { label: 'Supported (Fail-closed BLOCK)', variant: 'info' },
    rewriteInput: {
      label: 'Fail-closed (Disabled)',
      detail: 'Defaults to BLOCK unless client rewrite is explicitly verified',
    },
    observeResult: 'Supported (Sanitized metadata)',
    offlineEnforcement: 'Supported (Local policy cache + SQLite queue)',
  },
  {
    slug: 'gemini-cli',
    name: 'Gemini CLI',
    verificationBadge: 'Local Adapter',
    preActionHook: { label: 'Pre-action adapter', variant: 'info' },
    denyAction: { label: 'Supported (Fail-closed BLOCK)', variant: 'info' },
    rewriteInput: {
      label: 'Fail-closed (Disabled)',
      detail: 'Defaults to BLOCK unless client rewrite is explicitly verified',
    },
    observeResult: 'Supported (Sanitized metadata)',
    offlineEnforcement: 'Supported (Local policy cache + SQLite queue)',
  },
];

interface InlineTestState {
  loading: boolean;
  result?: IntegrationTestResult;
  error?: string;
}

function isTestHealthy(result: IntegrationTestResult): boolean {
  if (typeof result.reachable === 'boolean') return result.reachable;
  if (typeof result.healthy === 'boolean') return result.healthy;
  if (typeof result.success === 'boolean') return result.success;
  if (typeof result.status === 'string') {
    return ['OK', 'HEALTHY', 'ACTIVE', 'REACHABLE', 'SUCCESS'].includes(
      result.status.toUpperCase(),
    );
  }
  return true;
}

function formatCapabilityName(cap: ConnectorCapability, index: number): string {
  return cap.name || cap.capabilityKey || cap.key || `Capability #${index + 1}`;
}

export function IntegrationsPage() {
  const { activeWorkspace, activeWorkspaceId, activeRole } = useWorkspace();

  const [connectors, setConnectors] = useState<ConnectorType[]>([]);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<IntegrationStatusFilter>('ALL');

  // Lazy connector capability cache keyed by connectorId
  const [capabilitiesByConnector, setCapabilitiesByConnector] = useState<
    Record<number, ConnectorCapability[]>
  >({});
  const [loadingCapsIds, setLoadingCapsIds] = useState<Record<number, boolean>>({});
  const [capsErrorByConnector, setCapsErrorByConnector] = useState<
    Record<number, string | null>
  >({});
  const [expandedConnectorIds, setExpandedConnectorIds] = useState<
    Record<number, boolean>
  >({});

  // Inline integration action states
  const [testStates, setTestStates] = useState<Record<number, InlineTestState>>({});
  const [disconnectingId, setDisconnectingId] = useState<number | null>(null);

  // Add Integration Modal state
  const [addOpen, setAddOpen] = useState<boolean>(false);
  const [selectedConnectorTypeId, setSelectedConnectorTypeId] = useState<string>('');
  const [displayName, setDisplayName] = useState<string>('');
  const [deviceId, setDeviceId] = useState<string>('');
  const [version, setVersion] = useState<string>('1.0.0');
  const [addSubmitting, setAddSubmitting] = useState<boolean>(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Delete Confirmation Modal state
  const [deleteTarget, setDeleteTarget] = useState<Integration | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const canManageIntegrations = hasPermission(activeRole, 'integrations:manage');

  const loadData = useCallback(
    async (workspaceId: number, isManualRefresh = false) => {
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      const [connectorsRes, integrationsRes] = await Promise.allSettled([
        apiClient.connectors.list(),
        apiClient.integrations.list(workspaceId),
      ]);

      const errors: string[] = [];

      if (connectorsRes.status === 'fulfilled') {
        const list = Array.isArray(connectorsRes.value) ? connectorsRes.value : [];
        setConnectors(list);
        setSelectedConnectorTypeId((current) =>
          current || (list[0] ? String(list[0].id) : ''),
        );
      } else {
        errors.push(
          getApiErrorMessage(connectorsRes.reason, 'Failed to load connector catalog.'),
        );
      }

      if (integrationsRes.status === 'fulfilled') {
        setIntegrations(
          Array.isArray(integrationsRes.value) ? integrationsRes.value : [],
        );
      } else {
        errors.push(
          getApiErrorMessage(
            integrationsRes.reason,
            'Failed to load workspace integrations.',
          ),
        );
      }

      if (errors.length > 0) {
        setError(errors.join(' '));
      }

      setLoading(false);
      setRefreshing(false);
    },
    [],
  );

  useEffect(() => {
    if (!activeWorkspaceId) {
      setIntegrations([]);
      setError(null);
      return;
    }
    void loadData(activeWorkspaceId, false);
  }, [activeWorkspaceId, loadData]);

  const toggleConnectorCapabilities = useCallback(
    async (connectorId: number) => {
      const isCurrentlyExpanded = Boolean(expandedConnectorIds[connectorId]);
      if (isCurrentlyExpanded) {
        setExpandedConnectorIds((prev) => ({ ...prev, [connectorId]: false }));
        return;
      }

      setExpandedConnectorIds((prev) => ({ ...prev, [connectorId]: true }));

      // Already cached
      if (capabilitiesByConnector[connectorId]) {
        return;
      }

      setLoadingCapsIds((prev) => ({ ...prev, [connectorId]: true }));
      setCapsErrorByConnector((prev) => ({ ...prev, [connectorId]: null }));
      try {
        const caps = await apiClient.connectors.capabilities(connectorId);
        setCapabilitiesByConnector((prev) => ({
          ...prev,
          [connectorId]: Array.isArray(caps) ? caps : [],
        }));
      } catch (err) {
        setCapsErrorByConnector((prev) => ({
          ...prev,
          [connectorId]: getApiErrorMessage(
            err,
            'Unable to fetch connector capabilities.',
          ),
        }));
      } finally {
        setLoadingCapsIds((prev) => ({ ...prev, [connectorId]: false }));
      }
    },
    [expandedConnectorIds, capabilitiesByConnector],
  );

  const handleTestConnection = async (integration: Integration) => {
    if (!activeWorkspaceId || !canManageIntegrations) return;
    setTestStates((prev) => ({
      ...prev,
      [integration.id]: { loading: true },
    }));
    try {
      const result = await apiClient.integrations.test(
        activeWorkspaceId,
        integration.id,
      );
      setTestStates((prev) => ({
        ...prev,
        [integration.id]: { loading: false, result },
      }));
    } catch (err) {
      setTestStates((prev) => ({
        ...prev,
        [integration.id]: {
          loading: false,
          error: getApiErrorMessage(err, 'Connection test failed.'),
        },
      }));
    }
  };

  const handleDisconnect = async (integration: Integration) => {
    if (!activeWorkspaceId || !canManageIntegrations) return;
    setDisconnectingId(integration.id);
    setError(null);
    try {
      await apiClient.integrations.disconnect(activeWorkspaceId, integration.id);
      setNotice(`Disconnected integration "${integration.displayName}".`);
      await loadData(activeWorkspaceId, true);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to disconnect integration.'));
    } finally {
      setDisconnectingId(null);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!activeWorkspaceId || !deleteTarget || !canManageIntegrations) return;
    setDeleteSubmitting(true);
    setDeleteError(null);
    try {
      await apiClient.integrations.delete(activeWorkspaceId, deleteTarget.id);
      const removedName = deleteTarget.displayName;
      setDeleteTarget(null);
      setNotice(`Deleted integration "${removedName}".`);
      await loadData(activeWorkspaceId, true);
    } catch (err) {
      setDeleteError(getApiErrorMessage(err, 'Failed to delete integration.'));
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const resetAddModal = useCallback(() => {
    if (addSubmitting) return;
    setAddOpen(false);
    setDisplayName('');
    setDeviceId('');
    setVersion('1.0.0');
    setAddError(null);
  }, [addSubmitting]);

  const handleAddSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !canManageIntegrations) return;

    const connectorTypeId = Number(selectedConnectorTypeId);
    const trimmedName = displayName.trim();
    const trimmedDevice = deviceId.trim();
    const trimmedVersion = version.trim();

    if (!Number.isInteger(connectorTypeId) || connectorTypeId <= 0) {
      setAddError('Select a valid AI connector type.');
      return;
    }
    if (!trimmedName) {
      setAddError('Display name is required.');
      return;
    }

    setAddSubmitting(true);
    setAddError(null);
    try {
      await apiClient.integrations.create(activeWorkspaceId, {
        connectorTypeId,
        displayName: trimmedName,
        ...(trimmedDevice ? { deviceId: trimmedDevice } : {}),
        ...(trimmedVersion ? { version: trimmedVersion } : {}),
      });
      setNotice(`Added integration "${trimmedName}".`);
      setAddOpen(false);
      setDisplayName('');
      setDeviceId('');
      setVersion('1.0.0');
      await loadData(activeWorkspaceId, true);
    } catch (err) {
      setAddError(getApiErrorMessage(err, 'Failed to create integration.'));
    } finally {
      setAddSubmitting(false);
    }
  };

  const filteredIntegrations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return integrations.filter((item) => {
      if (statusFilter !== 'ALL' && item.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.displayName.toLowerCase().includes(q) ||
        (item.connectorType?.displayName ?? '').toLowerCase().includes(q) ||
        (item.connectorType?.slug ?? '').toLowerCase().includes(q) ||
        (item.deviceId ?? '').toLowerCase().includes(q) ||
        item.version.toLowerCase().includes(q)
      );
    });
  }, [integrations, searchQuery, statusFilter]);

  if (!activeWorkspaceId || !activeWorkspace) {
    return (
      <EmptyState
        icon={<Blocks className="h-5 w-5" />}
        title="No workspace selected"
        description="Select or create a workspace to inspect AI tool integrations and connector enforcement capabilities."
      />
    );
  }

  return (
    <div className="space-y-6">
      <Presence/>
      {activeRole === 'VIEWER' && <ReadOnlyNotice role={activeRole} />}

      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/90 px-4 py-3 text-xs text-emerald-900"
        >
          <span className="flex items-center gap-2 font-medium">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
            {notice}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-xs font-semibold text-emerald-700 hover:text-emerald-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <ErrorBanner
          title="Integrations sync warning"
          message={error}
          onRetry={() => void loadData(activeWorkspaceId, true)}
          onDismiss={() => setError(null)}
        />
      )}

      {/* Section 1: Configured Workspace Integrations */}
      <Card>
        <CardHeader
          title="Configured Workspace Integrations"
          subtitle={`AI tool connectors active in ${activeWorkspace.name} (${formatNumber(integrations.length)} configured)`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void loadData(activeWorkspaceId, true)}
                disabled={loading || refreshing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>

              <RoleGate permission="integrations:manage">
                <button
                  type="button"
                  onClick={() => {
                    setAddError(null);
                    if (!selectedConnectorTypeId && connectors[0]) {
                      setSelectedConnectorTypeId(String(connectors[0].id));
                    }
                    setAddOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Integration
                </button>
              </RoleGate>
            </div>
          }
        />

        {/* Search & Status Filter */}
        <div className="flex flex-col gap-3 border-b border-slate-100 bg-slate-50/60 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-xs">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
            />
            <input
              type="search"
              aria-label="Search workspace integrations"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, connector, device ID…"
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div
            role="group"
            aria-label="Filter integrations by status"
            className="flex flex-wrap items-center gap-1.5"
          >
            {STATUS_FILTERS.map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  statusFilter === status
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                {status}
              </button>
            ))}
          </div>
        </div>

        <CardContent className="p-0">
          {loading ? (
            <div className="p-5">
              <TableSkeleton rows={4} />
            </div>
          ) : filteredIntegrations.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<Blocks className="h-5 w-5" />}
                title={
                  integrations.length === 0
                    ? 'No AI integrations configured yet'
                    : 'No integrations match your filter'
                }
                description={
                  integrations.length === 0
                    ? 'Register a workspace integration for Claude Code, Cursor, Antigravity, or Gemini CLI to track enforcement coverage.'
                    : 'Clear your status filter or search query to see other configured integrations.'
                }
                action={
                  integrations.length === 0 ? (
                    <RoleGate permission="integrations:manage">
                      <button
                        type="button"
                        onClick={() => setAddOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add Integration
                      </button>
                    </RoleGate>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setStatusFilter('ALL');
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Clear Filters
                    </button>
                  )
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Integration</th>
                    <th className="px-4 py-3">Connector Type</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Device ID</th>
                    <th className="px-4 py-3">Version</th>
                    <th className="px-4 py-3">Last Connected</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredIntegrations.map((integration) => {
                    const testState = testStates[integration.id];
                    const isDisconnected = integration.status === 'DISCONNECTED';

                    return (
                      <tr
                        key={integration.id}
                        className="transition-colors hover:bg-slate-50/70"
                      >
                        <td className="px-5 py-3.5">
                          <p className="font-semibold text-slate-900">
                            {integration.displayName}
                          </p>
                          {testState && !testState.loading && (
                            <div className="mt-1.5">
                              {testState.error ? (
                                <Badge variant="danger" size="sm">
                                  <XCircle className="h-3 w-3" />
                                  {testState.error}
                                </Badge>
                              ) : testState.result ? (
                                <Badge
                                  variant={
                                    isTestHealthy(testState.result)
                                      ? 'success'
                                      : 'danger'
                                  }
                                  size="sm"
                                >
                                  {isTestHealthy(testState.result) ? (
                                    <CheckCircle2 className="h-3 w-3" />
                                  ) : (
                                    <XCircle className="h-3 w-3" />
                                  )}
                                  {isTestHealthy(testState.result)
                                    ? 'Connection Healthy'
                                    : 'Connection Unreachable'}
                                  {typeof testState.result.latencyMs === 'number' &&
                                    ` · ${testState.result.latencyMs}ms`}
                                  {typeof testState.result.capabilitiesCount ===
                                    'number' &&
                                    ` · ${testState.result.capabilitiesCount} caps`}
                                </Badge>
                              ) : null}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <p className="font-medium text-slate-800">
                            {integration.connectorType?.displayName ?? 'Custom Connector'}
                          </p>
                          {integration.connectorType?.slug && (
                            <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                              {integration.connectorType.slug}
                            </p>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <StatusBadge status={integration.status} />
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 font-mono text-[11px] text-slate-600">
                          {integration.deviceId || 'Workspace-wide'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 font-mono text-[11px] text-slate-600">
                          v{integration.version}
                        </td>
                        <td
                          className="whitespace-nowrap px-4 py-3.5 text-slate-500"
                          title={formatDateTime(integration.connectedAt)}
                        >
                          {formatRelativeTime(integration.connectedAt)}
                        </td>
                        <td className="whitespace-nowrap px-5 py-3.5 text-right">
                          <RoleGate
                            permission="integrations:manage"
                            fallback={
                              <span className="text-[11px] text-slate-400">
                                View only
                              </span>
                            }
                          >
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={testState?.loading}
                                onClick={() => void handleTestConnection(integration)}
                                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50"
                              >
                                {testState?.loading ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <PlugZap className="h-3 w-3" />
                                )}
                                Test Connection
                              </button>

                              <button
                                type="button"
                                disabled={
                                  isDisconnected || disconnectingId === integration.id
                                }
                                onClick={() => void handleDisconnect(integration)}
                                className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1 text-[11px] font-semibold text-amber-800 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                {disconnectingId === integration.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Unplug className="h-3 w-3" />
                                )}
                                Disconnect
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteError(null);
                                  setDeleteTarget(integration);
                                }}
                                aria-label={`Delete ${integration.displayName}`}
                                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition-colors hover:bg-rose-100"
                              >
                                <Trash2 className="h-3 w-3" />
                                Delete
                              </button>
                            </div>
                          </RoleGate>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Section 2: Connector Catalog with Lazy Capability Inspection */}
      {connectors.length > 0 && (
        <Card>
          <CardHeader
            title="Available Connector Catalog"
            subtitle="Inspect backend-registered AI tool connectors and lazily query declared capabilities."
          />
          <CardContent>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {connectors.map((connector) => {
                const isExpanded = Boolean(expandedConnectorIds[connector.id]);
                const isLoadingCaps = Boolean(loadingCapsIds[connector.id]);
                const caps = capabilitiesByConnector[connector.id];
                const capsError = capsErrorByConnector[connector.id];

                return (
                  <div
                    key={connector.id}
                    className="rounded-xl border border-slate-200/90 bg-slate-50/40 p-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-slate-900">
                            {connector.displayName}
                          </h3>
                          <Badge variant="neutral" className="font-mono">
                            {connector.slug}
                          </Badge>
                        </div>
                        <p className="mt-1 text-xs text-slate-500">
                          Vendor: <span className="font-medium text-slate-700">{connector.vendor}</span>
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {connector.documentationUrl && (
                          <a
                            href={connector.documentationUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                          >
                            Docs
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => void toggleConnectorCapabilities(connector.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                        >
                          Capabilities
                          {isExpanded ? (
                            <ChevronUp className="h-3 w-3" />
                          ) : (
                            <ChevronDown className="h-3 w-3" />
                          )}
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-3 border-t border-slate-200/80 pt-3">
                        {isLoadingCaps ? (
                          <LoadingState compact label="Loading connector capabilities…" />
                        ) : capsError ? (
                          <ErrorBanner
                            title="Capability query failed"
                            message={capsError}
                          />
                        ) : !caps || caps.length === 0 ? (
                          <p className="text-xs text-slate-500">
                            No server capability declarations returned for this connector.
                          </p>
                        ) : (
                          <ul className="space-y-2">
                            {caps.map((cap, idx) => (
                              <li
                                key={cap.id ?? `${connector.id}-${idx}`}
                                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-white px-3 py-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <p className="truncate font-mono text-[11px] font-semibold text-slate-800">
                                    {formatCapabilityName(cap, idx)}
                                  </p>
                                  {cap.description && (
                                    <p className="mt-0.5 text-[11px] text-slate-500">
                                      {cap.description}
                                    </p>
                                  )}
                                </div>
                                <Badge
                                  variant={
                                    cap.supported === false || cap.enabled === false
                                      ? 'neutral'
                                      : 'success'
                                  }
                                >
                                  {cap.supported === false || cap.enabled === false
                                    ? 'Disabled'
                                    : 'Supported'}
                                </Badge>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Section 3: Verified Connector Capability & Bypass Matrix */}
      <Card>
        <CardHeader
          title="Adapter reference & limitations"
          subtitle="Adapter design only. Check computer status above for actual hook coverage. A connection test does not verify prevention."
          action={
            <Badge variant="indigo" size="md">
              Not device verification
            </Badge>
          }
        />
        <CardContent className="space-y-5">
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Connector</th>
                  <th className="px-4 py-3">Pre-action hook</th>
                  <th className="px-4 py-3">Deny action</th>
                  <th className="px-4 py-3">Rewrite input (REDACT)</th>
                  <th className="px-4 py-3">Observe result</th>
                  <th className="px-4 py-3">Offline enforcement</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {VERIFIED_CONNECTOR_MATRIX.map((row) => (
                  <tr key={row.slug} className="align-top hover:bg-slate-50/70">
                    <td className="whitespace-nowrap px-4 py-3.5">
                      <p className="font-semibold text-slate-900">{row.name}</p>
                      <div className="mt-1">
                        <Badge
                          variant={row.verifiedPrimary ? 'success' : 'neutral'}
                          dot={row.verifiedPrimary}
                        >
                          {row.verificationBadge}
                        </Badge>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5">
                      <Badge variant={row.preActionHook.variant} dot>
                        {row.preActionHook.label}
                      </Badge>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5">
                      <Badge variant={row.denyAction.variant} dot>
                        {row.denyAction.label}
                      </Badge>
                    </td>
                    <td className="max-w-xs px-4 py-3.5">
                      <Badge variant="warning" dot>
                        {row.rewriteInput.label}
                      </Badge>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                        {row.rewriteInput.detail}
                      </p>
                    </td>
                    <td className="px-4 py-3.5 text-slate-700">
                      {row.observeResult}
                    </td>
                    <td className="px-4 py-3.5 text-slate-700">
                      {row.offlineEnforcement}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Explicit Scope & Known Limitations Callout */}
          <div
            role="note"
            className="rounded-xl border border-amber-200/90 bg-amber-50/80 p-4 text-xs text-amber-950"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div className="space-y-2">
                <p className="font-semibold text-amber-950">
                  Scope &amp; Known Limitations (Bypass Disclosure)
                </p>
                <p className="leading-relaxed text-amber-900">
                  Local tool hooks provide deterministic sub-5ms guardrails for hooked AI
                  coding assistants, but cannot eliminate every out-of-band exfiltration
                  path on an unmanaged workstation:
                </p>
                <ul className="list-disc space-y-1 pl-4 leading-relaxed text-amber-900">
                  <li>
                    <span className="font-semibold">Browser AI tools:</span> Web-based AI
                    chat interfaces accessed directly in a browser operate outside local
                    IDE/CLI tool hooks.
                  </li>
                  <li>
                    <span className="font-semibold">User copy/paste:</span> Sensitive
                    content manually copied and pasted by a user outside hooked tool
                    invocations is not intercepted.
                  </li>
                  <li>
                    <span className="font-semibold">Same-user OS privileges:</span> The
                    local agent executes under the same OS user account; a developer with
                    local shell privileges can stop the daemon, edit hook files, or invoke
                    unhooked binaries.
                  </li>
                  <li>
                    <span className="font-semibold">Fail-closed REDACT policy:</span>{' '}
                    Input rewriting (<span className="font-mono">REDACT</span>) defaults
                    to disabled (escalating to <span className="font-mono">BLOCK</span>)
                    unless explicitly verified for the target connector version.
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Add Integration Modal (OWNER / ADMIN) */}
      <Modal
        open={addOpen}
        onClose={resetAddModal}
        size="md"
        title="Add Workspace Integration"
        subtitle={`Connect an AI assistant to ${activeWorkspace.name} for centralized visibility and policy coverage.`}
      >
        <form onSubmit={handleAddSubmit} className="space-y-4">
          {addError && (
            <ErrorBanner
              title="Could not add integration"
              message={addError}
              onDismiss={() => setAddError(null)}
            />
          )}

          <div>
            <label
              htmlFor="integration-connector-type"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Connector Type
            </label>
            <select
              id="integration-connector-type"
              required
              value={selectedConnectorTypeId}
              onChange={(e) => setSelectedConnectorTypeId(e.target.value)}
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              {connectors.length === 0 ? (
                <option value="">No connectors available</option>
              ) : (
                connectors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName} ({c.vendor} · {c.slug})
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label
              htmlFor="integration-display-name"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Display Name
            </label>
            <input
              id="integration-display-name"
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g., Core Platform Claude Code"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="integration-device-id"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
              >
                Device ID (Optional)
              </label>
              <input
                id="integration-device-id"
                type="text"
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
                placeholder="e.g., dev-workstation-01"
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="integration-version"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
              >
                Connector Version
              </label>
              <input
                id="integration-version"
                type="text"
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="1.0.0"
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={resetAddModal}
              disabled={addSubmitting}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={addSubmitting || connectors.length === 0}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-60"
            >
              {addSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Add Integration
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Integration Confirmation Modal */}
      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleteSubmitting) {
            setDeleteTarget(null);
            setDeleteError(null);
          }
        }}
        size="sm"
        title="Delete Integration"
        subtitle={
          deleteTarget
            ? `Remove "${deleteTarget.displayName}" from ${activeWorkspace.name}`
            : undefined
        }
        footer={
          <>
            <button
              type="button"
              disabled={deleteSubmitting}
              onClick={() => {
                setDeleteTarget(null);
                setDeleteError(null);
              }}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleteSubmitting}
              onClick={() => void handleDeleteConfirm()}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
            >
              {deleteSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Delete Integration
            </button>
          </>
        }
      >
        {deleteTarget && (
          <div className="space-y-4">
            {deleteError && (
              <ErrorBanner
                title="Delete failed"
                message={deleteError}
                onDismiss={() => setDeleteError(null)}
              />
            )}
            <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50/90 p-3.5 text-xs text-rose-900">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <p className="leading-relaxed">
                Deleting <span className="font-semibold">{deleteTarget.displayName}</span>{' '}
                removes its workspace registration and capability snapshot. Historical
                telemetry events remain governed by workspace retention policies.
              </p>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export default IntegrationsPage;
