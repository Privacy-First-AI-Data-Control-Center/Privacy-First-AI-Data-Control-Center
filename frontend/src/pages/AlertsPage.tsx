import {useRefresh} from '../lib/live';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertOctagon,
  Bell,
  CheckCircle2,
  Clock,
  Flame,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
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
  SeverityBadge,
  StatCard,
  StatGridSkeleton,
  StatusBadge,
  TableSkeleton,
} from '../components/ui';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime, formatNumber, formatRelativeTime } from '../lib/format';
import { hasPermission } from '../lib/rbac';
import type {
  Alert,
  AlertHistory,
  AlertSeverity,
  AlertStatistics,
  AlertStatus,
  AlertType,
  CreateAlertRequest,
  WorkspaceMember,
} from '../types/api';

type StatusFilter = 'ALL' | AlertStatus;
type SeverityFilter = 'ALL' | AlertSeverity;
type TriageActionType = 'acknowledge' | 'resolve' | 'reopen';

const STATUS_FILTERS: readonly { value: StatusFilter; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'OPEN', label: 'Open' },
  { value: 'ACKNOWLEDGED', label: 'Acknowledged' },
  { value: 'RESOLVED', label: 'Resolved' },
];

const SEVERITY_FILTERS: readonly SeverityFilter[] = [
  'ALL',
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'LOW',
  'INFO',
];

const ALERT_TYPES: readonly AlertType[] = [
  'POLICY_VIOLATION',
  'RISK_THRESHOLD',
  'CONNECTOR_FAILURE',
  'UNEXPECTED_ACCESS',
];

const ALERT_SEVERITIES: readonly AlertSeverity[] = [
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'LOW',
  'INFO',
];

function extractGroupedCount(
  collection: unknown,
  keyField: 'status' | 'severity',
  target: string,
): number | null {
  if (!collection) return null;
  const upperTarget = target.toUpperCase();

  if (Array.isArray(collection)) {
    let found = false;
    let sum = 0;
    for (const item of collection) {
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        const rawKey = record[keyField];
        if (typeof rawKey === 'string' && rawKey.toUpperCase() === upperTarget) {
          found = true;
          sum += Number(record.count ?? 0);
        }
      }
    }
    return found ? sum : 0;
  }

  if (typeof collection === 'object') {
    const entries = Object.entries(collection as Record<string, unknown>);
    for (const [k, v] of entries) {
      if (k.toUpperCase() === upperTarget) {
        return Number(v ?? 0);
      }
    }
    return 0;
  }

  return null;
}

function getMemberUserId(member: WorkspaceMember): number | null {
  return member.user?.id ?? member.userId ?? null;
}

function getMemberDisplayLabel(member: WorkspaceMember): string {
  const name =
    member.user?.displayName ||
    member.user?.username ||
    `User #${member.userId ?? member.id}`;
  return `${name} (${member.role})`;
}

export function AlertsPage() {
  const { activeWorkspace, activeWorkspaceId, activeRole } = useWorkspace();
  const canTriage = hasPermission(activeRole, 'alerts:triage');
  const canManage = hasPermission(activeRole, 'alerts:manage');

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('ALL');
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [stats, setStats] = useState<AlertStatistics | null>(null);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Triage note modal (Acknowledge / Resolve / Reopen)
  const [triageTarget, setTriageTarget] = useState<{
    alert: Alert;
    action: TriageActionType;
  } | null>(null);
  const [triageNote, setTriageNote] = useState('');
  const [triageSubmitting, setTriageSubmitting] = useState(false);
  const [triageError, setTriageError] = useState<string | null>(null);

  // Assign modal (OWNER/ADMIN)
  const [assignTarget, setAssignTarget] = useState<Alert | null>(null);
  const [assignUserId, setAssignUserId] = useState<string>('');
  const [assignNote, setAssignNote] = useState('');
  const [assignSubmitting, setAssignSubmitting] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  // Create Alert modal (OWNER/ADMIN)
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState('');
  const [createType, setCreateType] = useState<AlertType>('POLICY_VIOLATION');
  const [createSeverity, setCreateSeverity] = useState<AlertSeverity>('HIGH');
  const [createRiskFindingId, setCreateRiskFindingId] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Alert History modal (All roles)
  const [historyAlert, setHistoryAlert] = useState<Alert | null>(null);
  const [historyEntries, setHistoryEntries] = useState<AlertHistory[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const loadAlertsData = useCallback(async (silent=false) => {
    if (!activeWorkspaceId) {
      setAlerts([]);
      setStats(null);
      return;
    }

    if(!silent)setLoading(true);
    setError(null);

    try {
      const queryParams = {
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        ...(severityFilter !== 'ALL' ? { severity: severityFilter } : {}),
      };

      const [alertsRes, statsRes] = await Promise.all([
        apiClient.alerts.list(activeWorkspaceId, queryParams),
        apiClient.alerts.statistics(activeWorkspaceId).catch(() => null),
      ]);

      setAlerts(Array.isArray(alertsRes) ? alertsRes : []);
      setStats(statsRes);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load workspace alerts'));
    } finally {
      setLoading(false);
    }
  }, [activeWorkspaceId, statusFilter, severityFilter]);

  useEffect(() => {
    void loadAlertsData();
  }, [loadAlertsData]);
  useRefresh(()=>{if(!loading)void loadAlertsData(true)});

  useEffect(() => {
    if (!activeWorkspaceId || !canManage) {
      setMembers([]);
      return;
    }

    let cancelled = false;
    async function loadMembers() {
      try {
        const list = await apiClient.members.list(activeWorkspaceId!);
        if (!cancelled) {
          setMembers(Array.isArray(list) ? list : []);
        }
      } catch {
        if (!cancelled) setMembers([]);
      }
    }

    void loadMembers();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, canManage]);

  const assignableMembers = useMemo(
    () =>
      members.filter(
        (m) => m.role !== 'VIEWER' && getMemberUserId(m) !== null,
      ),
    [members],
  );

  const kpis = useMemo(() => {
    const totalFromStats =
      typeof stats?.total === 'number' ? stats.total : null;
    const openFromStats =
      extractGroupedCount(stats?.byStatus, 'status', 'OPEN') ??
      (typeof stats?.open === 'number' ? stats.open : null);
    const ackFromStats = extractGroupedCount(
      stats?.byStatus,
      'status',
      'ACKNOWLEDGED',
    );
    const resolvedFromStats = extractGroupedCount(
      stats?.byStatus,
      'status',
      'RESOLVED',
    );
    const criticalFromStats = extractGroupedCount(
      stats?.bySeverity,
      'severity',
      'CRITICAL',
    );
    const highFromStats = extractGroupedCount(
      stats?.bySeverity,
      'severity',
      'HIGH',
    );

    const total = totalFromStats ?? alerts.length;
    const open =
      openFromStats ?? alerts.filter((a) => a.status === 'OPEN').length;
    const acknowledged =
      ackFromStats ?? alerts.filter((a) => a.status === 'ACKNOWLEDGED').length;
    const resolved =
      resolvedFromStats ?? alerts.filter((a) => a.status === 'RESOLVED').length;
    const criticalHigh =
      criticalFromStats !== null && highFromStats !== null
        ? criticalFromStats + highFromStats
        : alerts.filter(
            (a) => a.severity === 'CRITICAL' || a.severity === 'HIGH',
          ).length;

    return { total, open, acknowledged, resolved, criticalHigh };
  }, [stats, alerts]);

  const openHistoryModal = async (alert: Alert) => {
    if (!activeWorkspaceId) return;
    setHistoryAlert(alert);
    setHistoryEntries([]);
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const items = await apiClient.alerts.history(activeWorkspaceId, alert.id);
      setHistoryEntries(Array.isArray(items) ? items : []);
    } catch (err) {
      setHistoryError(
        getApiErrorMessage(err, 'Failed to load alert triage history'),
      );
    } finally {
      setHistoryLoading(false);
    }
  };

  const openTriageModal = (alert: Alert, action: TriageActionType) => {
    setTriageTarget({ alert, action });
    setTriageNote('');
    setTriageError(null);
  };

  const handleConfirmTriage = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !triageTarget) return;

    const { alert, action } = triageTarget;
    if ((action === 'acknowledge' || action === 'resolve') && !canTriage) return;
    if (action === 'reopen' && !canManage) return;

    const notePayload = triageNote.trim() ? { note: triageNote.trim() } : {};
    setTriageSubmitting(true);
    setTriageError(null);
    try {
      if (action === 'acknowledge') {
        await apiClient.alerts.acknowledge(
          activeWorkspaceId,
          alert.id,
          notePayload,
        );
        setFeedback(`Alert #${alert.id} acknowledged.`);
      } else if (action === 'resolve') {
        await apiClient.alerts.resolve(
          activeWorkspaceId,
          alert.id,
          notePayload,
        );
        setFeedback(`Alert #${alert.id} resolved.`);
      } else {
        await apiClient.alerts.reopen(activeWorkspaceId, alert.id, notePayload);
        setFeedback(`Alert #${alert.id} reopened.`);
      }
      setTriageTarget(null);
      await loadAlertsData();
    } catch (err) {
      setTriageError(getApiErrorMessage(err, `Failed to ${action} alert`));
    } finally {
      setTriageSubmitting(false);
    }
  };

  const openAssignModal = (alert: Alert) => {
    setAssignTarget(alert);
    setAssignUserId(
      alert.assignedUserId !== null ? String(alert.assignedUserId) : '',
    );
    setAssignNote('');
    setAssignError(null);
  };

  const handleConfirmAssign = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !assignTarget || !canManage) return;

    const parsedId = assignUserId.trim() ? Number(assignUserId) : null;
    setAssignSubmitting(true);
    setAssignError(null);
    try {
      await apiClient.alerts.assign(activeWorkspaceId, assignTarget.id, {
        assignedUserId: parsedId,
        note: assignNote.trim() || undefined,
      });
      setFeedback(
        parsedId !== null
          ? `Alert #${assignTarget.id} assigned.`
          : `Alert #${assignTarget.id} unassigned.`,
      );
      setAssignTarget(null);
      await loadAlertsData();
    } catch (err) {
      setAssignError(getApiErrorMessage(err, 'Failed to assign alert'));
    } finally {
      setAssignSubmitting(false);
    }
  };

  const handleCreateAlert = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !canManage) return;

    const trimmedTitle = createTitle.trim();
    if (!trimmedTitle) {
      setCreateError('Alert title is required.');
      return;
    }

    const payload: CreateAlertRequest = {
      title: trimmedTitle,
      alertType: createType,
      severity: createSeverity,
    };

    if (createRiskFindingId.trim()) {
      const parsed = Number(createRiskFindingId.trim());
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setCreateError('Risk Finding ID must be a positive integer.');
        return;
      }
      payload.riskFindingId = parsed;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const created = await apiClient.alerts.create(activeWorkspaceId, payload);
      setCreateOpen(false);
      setCreateTitle('');
      setCreateRiskFindingId('');
      setFeedback(`Created alert #${created.id}: "${created.title}".`);
      await loadAlertsData();
    } catch (err) {
      setCreateError(getApiErrorMessage(err, 'Failed to create alert'));
    } finally {
      setCreating(false);
    }
  };

  const triageActionLabels: Record<
    TriageActionType,
    { title: string; button: string; description: string }
  > = {
    acknowledge: {
      title: 'Acknowledge Alert',
      button: 'Confirm Acknowledge',
      description:
        'Marks this alert as actively under investigation and appends an audit trail entry.',
    },
    resolve: {
      title: 'Resolve Alert',
      button: 'Confirm Resolve',
      description:
        'Closes this alert with a resolution timestamp and records your triage note.',
    },
    reopen: {
      title: 'Reopen Resolved Alert',
      button: 'Confirm Reopen',
      description:
        'Returns this resolved alert to OPEN status for follow-up investigation.',
    },
  };

  return (
    <div className="space-y-5">
      <ReadOnlyNotice />

      {feedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span className="font-medium">{feedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium text-emerald-700 hover:text-emerald-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <ErrorBanner
          title="Unable to load alerts"
          message={error}
          onRetry={() => void loadAlertsData()}
          onDismiss={() => setError(null)}
        />
      )}

      {/* Top KPI Strip */}
      {loading && alerts.length === 0 && !stats ? (
        <StatGridSkeleton count={5} />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <StatCard
            label="Total Alerts"
            value={formatNumber(kpis.total)}
            subtitle="Workspace lifetime"
            tone="indigo"
            icon={<Bell className="h-5 w-5" />}
          />
          <StatCard
            label="Open"
            value={formatNumber(kpis.open)}
            subtitle="Needs triage"
            tone="rose"
            icon={<AlertOctagon className="h-5 w-5" />}
          />
          <StatCard
            label="Acknowledged"
            value={formatNumber(kpis.acknowledged)}
            subtitle="In progress"
            tone="amber"
            icon={<Clock className="h-5 w-5" />}
          />
          <StatCard
            label="Resolved"
            value={formatNumber(kpis.resolved)}
            subtitle="Closed incidents"
            tone="emerald"
            icon={<ShieldCheck className="h-5 w-5" />}
          />
          <StatCard
            label="Critical / High"
            value={formatNumber(kpis.criticalHigh)}
            subtitle="Priority severity"
            tone="rose"
            icon={<Flame className="h-5 w-5" />}
          />
        </div>
      )}

      <Card>
        <CardHeader
          title="Alert Triage Queue"
          subtitle={
            activeWorkspace
              ? `Policy violations, risk spikes, and connector incidents in ${activeWorkspace.name}. Click any alert to inspect its audit history.`
              : 'Select a workspace to triage alerts'
          }
          action={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadAlertsData()}
                disabled={loading || !activeWorkspaceId}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
              <RoleGate permission="alerts:manage">
                <button
                  type="button"
                  onClick={() => {
                    setCreateError(null);
                    setCreateOpen(true);
                  }}
                  disabled={!activeWorkspaceId}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create Alert
                </button>
              </RoleGate>
            </div>
          }
        />

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/60 px-5 py-3">
          <div
            role="tablist"
            aria-label="Filter alerts by status"
            className="flex flex-wrap items-center gap-1.5"
          >
            {STATUS_FILTERS.map((tab) => {
              const active = statusFilter === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.value)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="alert-severity-filter"
              className="text-xs font-medium text-slate-600"
            >
              Severity:
            </label>
            <select
              id="alert-severity-filter"
              value={severityFilter}
              onChange={(e) =>
                setSeverityFilter(e.target.value as SeverityFilter)
              }
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              {SEVERITY_FILTERS.map((sev) => (
                <option key={sev} value={sev}>
                  {sev === 'ALL' ? 'All Severities' : sev}
                </option>
              ))}
            </select>
          </div>
        </div>

        <CardContent className="p-0">
          {!activeWorkspaceId ? (
            <div className="p-5">
              <EmptyState
                icon={<Bell className="h-5 w-5" />}
                title="No workspace selected"
                description="Select a workspace from the sidebar to review alerts."
              />
            </div>
          ) : loading && alerts.length === 0 ? (
            <div className="p-5">
              <TableSkeleton rows={5} />
            </div>
          ) : alerts.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<Bell className="h-5 w-5" />}
                title="No alerts match the current filters"
                description="Your workspace has no alerts matching this status and severity combination."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200/80 text-left text-xs">
                <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-3">
                      Severity &amp; Status
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Alert
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Type
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Assigned To
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Created
                    </th>
                    {canTriage && (
                      <th scope="col" className="px-5 py-3 text-right">
                        Triage Actions
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {alerts.map((alert) => {
                    const assigneeLabel =
                      alert.assignedUser?.displayName ||
                      alert.assignedUser?.username ||
                      (alert.assignedUserId
                        ? `User #${alert.assignedUserId}`
                        : 'Unassigned');

                    return (
                      <tr
                        key={alert.id}
                        onClick={() => void openHistoryModal(alert)}
                        className="cursor-pointer transition-colors hover:bg-slate-50/90"
                      >
                        <td className="px-5 py-3.5 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <SeverityBadge severity={alert.severity} />
                            <StatusBadge status={alert.status} />
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="font-semibold text-slate-900">
                            {alert.title}
                          </div>
                          <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-slate-400">
                            <History className="h-3 w-3" />
                            Alert #{alert.id} · Click for audit trail
                          </p>
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <Badge variant="neutral" className="font-mono">
                            {alert.alertType}
                          </Badge>
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap text-slate-700">
                          {assigneeLabel}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <div className="text-slate-700">
                            {formatDateTime(alert.createdAt)}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {formatRelativeTime(alert.createdAt)}
                          </div>
                        </td>

                        {canTriage && (
                          <td
                            className="px-5 py-3.5 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <RoleGate permission="alerts:triage">
                                {alert.status === 'OPEN' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openTriageModal(alert, 'acknowledge')
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 transition-colors hover:bg-amber-100"
                                  >
                                    Acknowledge
                                  </button>
                                )}
                                {alert.status !== 'RESOLVED' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openTriageModal(alert, 'resolve')
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100"
                                  >
                                    Resolve
                                  </button>
                                )}
                              </RoleGate>

                              <RoleGate permission="alerts:manage">
                                <button
                                  type="button"
                                  onClick={() => openAssignModal(alert)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
                                >
                                  <UserCheck className="h-3 w-3 text-indigo-600" />
                                  Assign
                                </button>
                                {alert.status === 'RESOLVED' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openTriageModal(alert, 'reopen')
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    Reopen
                                  </button>
                                )}
                              </RoleGate>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Triage Action Note Modal (Acknowledge / Resolve / Reopen) */}
      <Modal
        open={triageTarget !== null}
        onClose={() => setTriageTarget(null)}
        size="md"
        title={
          triageTarget
            ? triageActionLabels[triageTarget.action].title
            : 'Alert Triage'
        }
        subtitle={
          triageTarget
            ? `Alert #${triageTarget.alert.id} — ${triageTarget.alert.title}`
            : undefined
        }
        footer={
          <>
            <button
              type="button"
              onClick={() => setTriageTarget(null)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            {triageTarget && (
              <button
                type="submit"
                form="alert-triage-form"
                disabled={triageSubmitting}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
              >
                {triageSubmitting
                  ? 'Saving…'
                  : triageActionLabels[triageTarget.action].button}
              </button>
            )}
          </>
        }
      >
        {triageTarget && (
          <form
            id="alert-triage-form"
            onSubmit={(e) => void handleConfirmTriage(e)}
            className="space-y-4"
          >
            {triageError && (
              <ErrorBanner
                title="Triage update failed"
                message={triageError}
                onDismiss={() => setTriageError(null)}
              />
            )}

            <p className="text-xs leading-relaxed text-slate-600">
              {triageActionLabels[triageTarget.action].description}
            </p>

            <div>
              <label
                htmlFor="triage-note"
                className="block text-xs font-semibold text-slate-700"
              >
                Triage Note (optional)
              </label>
              <textarea
                id="triage-note"
                rows={3}
                value={triageNote}
                onChange={(e) => setTriageNote(e.target.value)}
                placeholder="Document remediation context without including raw secrets or credentials."
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </form>
        )}
      </Modal>

      {/* Assign Alert Modal (OWNER/ADMIN) */}
      <Modal
        open={assignTarget !== null}
        onClose={() => setAssignTarget(null)}
        size="md"
        title="Assign Alert Owner"
        subtitle={
          assignTarget
            ? `Alert #${assignTarget.id} — ${assignTarget.title}`
            : undefined
        }
        footer={
          <>
            <button
              type="button"
              onClick={() => setAssignTarget(null)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="assign-alert-form"
              disabled={assignSubmitting}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
            >
              {assignSubmitting ? 'Assigning…' : 'Save Assignment'}
            </button>
          </>
        }
      >
        <form
          id="assign-alert-form"
          onSubmit={(e) => void handleConfirmAssign(e)}
          className="space-y-4"
        >
          {assignError && (
            <ErrorBanner
              title="Assignment failed"
              message={assignError}
              onDismiss={() => setAssignError(null)}
            />
          )}

          <div>
            <label
              htmlFor="assign-member-select"
              className="block text-xs font-semibold text-slate-700"
            >
              Assigned Workspace Member
            </label>
            <select
              id="assign-member-select"
              value={assignUserId}
              onChange={(e) => setAssignUserId(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="">Unassigned</option>
              {assignableMembers.map((member) => {
                const uid = getMemberUserId(member);
                if (uid === null) return null;
                return (
                  <option key={uid} value={String(uid)}>
                    {getMemberDisplayLabel(member)}
                  </option>
                );
              })}
            </select>
            <p className="mt-1 text-[11px] text-slate-500">
              Only OWNER, ADMIN, and MEMBER accounts can be assigned alerts
              (read-only VIEWER accounts are excluded).
            </p>
          </div>

          <div>
            <label
              htmlFor="assign-note"
              className="block text-xs font-semibold text-slate-700"
            >
              Assignment Note (optional)
            </label>
            <input
              id="assign-note"
              type="text"
              value={assignNote}
              onChange={(e) => setAssignNote(e.target.value)}
              placeholder="e.g., Assigned to on-call security engineer"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
        </form>
      </Modal>

      {/* Create Alert Modal (OWNER/ADMIN) */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        size="md"
        title="Create Workspace Alert"
        subtitle="Manually log a governance alert for investigation and triage tracking."
        footer={
          <>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="create-alert-form"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {creating ? 'Creating…' : 'Create Alert'}
            </button>
          </>
        }
      >
        <form
          id="create-alert-form"
          onSubmit={(e) => void handleCreateAlert(e)}
          className="space-y-4"
        >
          {createError && (
            <ErrorBanner
              title="Unable to create alert"
              message={createError}
              onDismiss={() => setCreateError(null)}
            />
          )}

          <div>
            <label
              htmlFor="create-alert-title"
              className="block text-xs font-semibold text-slate-700"
            >
              Alert Title
            </label>
            <input
              id="create-alert-title"
              type="text"
              required
              value={createTitle}
              onChange={(e) => setCreateTitle(e.target.value)}
              placeholder="e.g., Repeated blocked attempts to read protected environment files"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="create-alert-type"
                className="block text-xs font-semibold text-slate-700"
              >
                Alert Type
              </label>
              <select
                id="create-alert-type"
                value={createType}
                onChange={(e) => setCreateType(e.target.value as AlertType)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              >
                {ALERT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="create-alert-severity"
                className="block text-xs font-semibold text-slate-700"
              >
                Severity
              </label>
              <select
                id="create-alert-severity"
                value={createSeverity}
                onChange={(e) =>
                  setCreateSeverity(e.target.value as AlertSeverity)
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
              >
                {ALERT_SEVERITIES.map((sev) => (
                  <option key={sev} value={sev}>
                    {sev}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="create-alert-finding-id"
              className="block text-xs font-semibold text-slate-700"
            >
              Linked Risk Finding ID (optional)
            </label>
            <input
              id="create-alert-finding-id"
              type="number"
              min={1}
              value={createRiskFindingId}
              onChange={(e) => setCreateRiskFindingId(e.target.value)}
              placeholder="Optional numeric risk finding ID"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
            />
          </div>
        </form>
      </Modal>

      {/* Alert History Modal */}
      <Modal
        open={historyAlert !== null}
        onClose={() => setHistoryAlert(null)}
        size="lg"
        title={historyAlert ? `Alert #${historyAlert.id} Triage History` : 'Alert History'}
        subtitle={historyAlert?.title}
        footer={
          <button
            type="button"
            onClick={() => setHistoryAlert(null)}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Close
          </button>
        }
      >
        {historyAlert && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <SeverityBadge severity={historyAlert.severity} size="md" />
              <StatusBadge status={historyAlert.status} size="md" />
              <Badge variant="neutral" size="md" className="font-mono">
                {historyAlert.alertType}
              </Badge>
              <span className="ml-auto text-[11px] text-slate-500">
                Created {formatDateTime(historyAlert.createdAt)}
              </span>
            </div>

            {historyLoading ? (
              <LoadingState compact label="Loading triage audit trail…" />
            ) : historyError ? (
              <ErrorBanner
                title="Unable to load history"
                message={historyError}
                onRetry={() => void openHistoryModal(historyAlert)}
              />
            ) : historyEntries.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                No triage history entries recorded yet for this alert.
              </p>
            ) : (
              <ol className="relative space-y-3 border-l border-slate-200 pl-5">
                {historyEntries.map((entry) => {
                  const actor =
                    entry.actorUser?.displayName ||
                    entry.actorUser?.username ||
                    (entry.actorUserId ? `User #${entry.actorUserId}` : 'System');
                  return (
                    <li
                      key={entry.id}
                      className="relative rounded-xl border border-slate-200 bg-white p-3.5"
                    >
                      <span
                        aria-hidden="true"
                        className="absolute -left-[25px] top-4 h-2.5 w-2.5 rounded-full border-2 border-white bg-indigo-500 ring-1 ring-indigo-200"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge variant="indigo" className="font-mono">
                            {entry.eventKind}
                          </Badge>
                          <span className="text-xs font-semibold text-slate-800">
                            {actor}
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-500">
                          {formatDateTime(entry.createdAt)}
                        </span>
                      </div>
                      {entry.note && (
                        <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
                          {entry.note}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

export default AlertsPage;
