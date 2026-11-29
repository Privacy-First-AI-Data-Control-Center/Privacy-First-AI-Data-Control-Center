import { Fragment, useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Filter,
  Lock,
  RefreshCw,
  RotateCcw,
  ScrollText,
} from 'lucide-react';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorBanner,
  TableSkeleton,
} from '../components/ui';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime, formatRelativeTime } from '../lib/format';
import { hasPermission } from '../lib/rbac';
import type { ActorType, AuditLog, QueryAuditLogsParams } from '../types/api';

const COMMON_TARGET_TYPES = [
  'ALERT',
  'POLICY',
  'RETENTION_SETTING',
  'EXPORT_JOB',
  'DELETION_REQUEST',
  'WORKSPACE',
  'DEVICE',
  'INTEGRATION',
  'USER',
] as const;

const COMMON_ACTIONS = [
  'ALERT_CREATED',
  'ALERT_UPDATED',
  'ALERT_ACKNOWLEDGED',
  'ALERT_RESOLVED',
  'ALERT_REOPENED',
  'ALERT_ASSIGNED',
  'RETENTION_CREATED',
  'RETENTION_UPDATED',
  'RETENTION_DELETED',
  'RETENTION_EXECUTED',
  'EXPORT_CREATED',
  'EXPORT_DOWNLOADED',
  'EXPORT_CANCELLED',
  'DELETION_REQUESTED',
  'DELETION_CANCELLED',
] as const;

function actorTypeVariant(actorType: ActorType) {
  if (actorType === 'USER') return 'indigo' as const;
  if (actorType === 'AGENT') return 'info' as const;
  return 'neutral' as const;
}

function toIsoDate(localDateTime: string): string | undefined {
  if (!localDateTime.trim()) return undefined;
  const parsed = new Date(localDateTime);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export function AuditLogsPage() {
  const { activeWorkspace, activeWorkspaceId, activeRole } = useWorkspace();
  const canViewAudit = hasPermission(activeRole, 'audit:view');

  // Form filter inputs
  const [actionInput, setActionInput] = useState('');
  const [targetTypeInput, setTargetTypeInput] = useState('');
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');

  // Applied query filters
  const [appliedFilters, setAppliedFilters] = useState<QueryAuditLogsParams>({});

  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());

  const loadAuditLogs = useCallback(async () => {
    if (!activeWorkspaceId || !canViewAudit) {
      setLogs([]);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.auditLogs.list(
        activeWorkspaceId,
        appliedFilters,
      );
      setLogs(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load workspace audit logs'));
    } finally {
      setLoading(false);
    }
  }, [activeWorkspaceId, canViewAudit, appliedFilters]);

  useEffect(() => {
    void loadAuditLogs();
  }, [loadAuditLogs]);

  const handleApplyFilters = (event: FormEvent) => {
    event.preventDefault();
    setAppliedFilters({
      ...(actionInput.trim() ? { action: actionInput.trim() } : {}),
      ...(targetTypeInput.trim() ? { targetType: targetTypeInput.trim() } : {}),
      ...(fromInput ? { from: toIsoDate(fromInput) } : {}),
      ...(toInput ? { to: toIsoDate(toInput) } : {}),
    });
  };

  const handleResetFilters = () => {
    setActionInput('');
    setTargetTypeInput('');
    setFromInput('');
    setToInput('');
    setAppliedFilters({});
  };

  const toggleExpanded = (logId: number) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(logId)) {
        next.delete(logId);
      } else {
        next.add(logId);
      }
      return next;
    });
  };

  if (!canViewAudit) {
    return (
      <Card>
        <CardContent>
          <EmptyState
            icon={<Lock className="h-5 w-5" />}
            title="Restricted to Workspace OWNER and ADMIN Roles"
            description="Administrative audit trails are access-controlled and enforced server-side. Contact a workspace administrator if you require governance audit access."
          />
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      {error && (
        <ErrorBanner
          title="Unable to load audit logs"
          message={error}
          onRetry={() => void loadAuditLogs()}
          onDismiss={() => setError(null)}
        />
      )}

      <Card>
        <CardHeader
          title="Administrative Audit Logs"
          subtitle={
            activeWorkspace
              ? `Tamper-evident governance log for ${activeWorkspace.name} (metadata sanitized; zero raw secrets)`
              : 'Select a workspace to review audit logs'
          }
          action={
            <button
              type="button"
              onClick={() => void loadAuditLogs()}
              disabled={loading || !activeWorkspaceId}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              />
              Refresh
            </button>
          }
        />

        {/* Filter Bar */}
        <form
          onSubmit={handleApplyFilters}
          className="border-b border-slate-100 bg-slate-50/70 px-5 py-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label
                htmlFor="audit-filter-action"
                className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500"
              >
                Action
              </label>
              <input
                id="audit-filter-action"
                list="audit-action-suggestions"
                type="text"
                value={actionInput}
                onChange={(e) => setActionInput(e.target.value)}
                placeholder="e.g., ALERT_RESOLVED"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <datalist id="audit-action-suggestions">
                {COMMON_ACTIONS.map((act) => (
                  <option key={act} value={act} />
                ))}
              </datalist>
            </div>

            <div>
              <label
                htmlFor="audit-filter-target"
                className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500"
              >
                Target Type
              </label>
              <input
                id="audit-filter-target"
                list="audit-target-suggestions"
                type="text"
                value={targetTypeInput}
                onChange={(e) => setTargetTypeInput(e.target.value)}
                placeholder="e.g., ALERT, RETENTION_SETTING"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              <datalist id="audit-target-suggestions">
                {COMMON_TARGET_TYPES.map((target) => (
                  <option key={target} value={target} />
                ))}
              </datalist>
            </div>

            <div>
              <label
                htmlFor="audit-filter-from"
                className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500"
              >
                From
              </label>
              <input
                id="audit-filter-from"
                type="datetime-local"
                value={fromInput}
                onChange={(e) => setFromInput(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="audit-filter-to"
                className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500"
              >
                To
              </label>
              <input
                id="audit-filter-to"
                type="datetime-local"
                value={toInput}
                onChange={(e) => setToInput(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div className="flex items-end gap-2">
              <button
                type="submit"
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs hover:bg-indigo-500"
              >
                <Filter className="h-3.5 w-3.5" />
                Apply
              </button>
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            </div>
          </div>
        </form>

        <CardContent className="p-0">
          {!activeWorkspaceId ? (
            <div className="p-5">
              <EmptyState
                icon={<ScrollText className="h-5 w-5" />}
                title="No workspace selected"
                description="Select a workspace from the sidebar to inspect administrative audit logs."
              />
            </div>
          ) : loading && logs.length === 0 ? (
            <div className="p-5">
              <TableSkeleton rows={6} />
            </div>
          ) : logs.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<ScrollText className="h-5 w-5" />}
                title="No audit log entries found"
                description="No administrative actions match your current filter criteria in this workspace."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200/80 text-left text-xs">
                <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th scope="col" className="w-10 px-4 py-3">
                      <span className="sr-only">Expand metadata</span>
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Timestamp
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Actor
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Action
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Target
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Request ID
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      Metadata
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {logs.map((log) => {
                    const isExpanded = expandedIds.has(log.id);
                    const hasMetadata =
                      log.metadata !== null &&
                      log.metadata !== undefined &&
                      Object.keys(log.metadata).length > 0;
                    const actorLabel =
                      log.actorUser?.displayName ||
                      log.actorUser?.username ||
                      log.actorType;

                    return (
                      <Fragment key={log.id}>
                        <tr className="transition-colors hover:bg-slate-50/90">
                          <td className="px-4 py-3">
                            {hasMetadata ? (
                              <button
                                type="button"
                                onClick={() => toggleExpanded(log.id)}
                                aria-expanded={isExpanded}
                                aria-label={
                                  isExpanded
                                    ? `Collapse metadata for audit log ${log.id}`
                                    : `Expand metadata for audit log ${log.id}`
                                }
                                className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-4 w-4" />
                                ) : (
                                  <ChevronRight className="h-4 w-4" />
                                )}
                              </button>
                            ) : (
                              <span className="inline-block w-6 text-center text-slate-300">
                                —
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="font-medium text-slate-800">
                              {formatDateTime(log.occurredAt)}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              {formatRelativeTime(log.occurredAt)}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-900">
                                {actorLabel}
                              </span>
                              <Badge variant={actorTypeVariant(log.actorType)}>
                                {log.actorType}
                              </Badge>
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <Badge variant="info" className="font-mono">
                              {log.action}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className="font-mono text-slate-800">
                              {log.targetType}
                            </span>
                            {log.targetId && (
                              <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                                #{log.targetId}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {log.requestId ? (
                              <code
                                title={log.requestId}
                                className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700"
                              >
                                {log.requestId.length > 16
                                  ? `${log.requestId.slice(0, 16)}…`
                                  : log.requestId}
                              </code>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            {hasMetadata ? (
                              <button
                                type="button"
                                onClick={() => toggleExpanded(log.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                              >
                                {isExpanded ? 'Hide JSON' : 'Inspect JSON'}
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">
                                No metadata
                              </span>
                            )}
                          </td>
                        </tr>

                        {isExpanded && hasMetadata && (
                          <tr className="bg-slate-50/90">
                            <td colSpan={7} className="px-6 py-4">
                              <div className="rounded-xl border border-slate-200 bg-slate-950 p-3.5 text-slate-100">
                                <div className="mb-2 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                  <span>
                                    Sanitized Audit Metadata (Log #{log.id})
                                  </span>
                                  {log.sourceIpHash && (
                                    <span className="font-mono">
                                      IP Hash: {log.sourceIpHash.slice(0, 14)}…
                                    </span>
                                  )}
                                </div>
                                <pre className="overflow-x-auto font-mono text-[11px] leading-relaxed text-emerald-300">
                                  {JSON.stringify(log.metadata, null, 2)}
                                </pre>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default AuditLogsPage;
