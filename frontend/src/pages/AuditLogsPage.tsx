import { Fragment, useEffect, useState, type FormEvent } from 'react';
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
  CardFooter,
  EmptyState,
  ErrorBanner,
  TableSkeleton,
} from '../components/ui';
import { usePagedFilters } from '../hooks/usePagedFilters';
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

const PAGE_SIZE = 20;
const DEFAULT_FILTERS = { action: '', targetType: '', from: '', to: '' };

export function AuditLogsPage() {
  const { activeWorkspaceId, activeRole } = useWorkspace();
  return <WorkspaceAuditLogs key={`${activeWorkspaceId}:${activeRole}`} />;
}

function WorkspaceAuditLogs() {
  const { activeWorkspace, activeWorkspaceId, activeRole } = useWorkspace();
  const canViewAudit = hasPermission(activeRole, 'audit:view');

  const { draft, setDraft, filters, apply, page, setPage } = usePagedFilters(DEFAULT_FILTERS);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(value => value + 1);

  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<number>>(() => new Set());

  const totalPages = Math.max(1, Math.ceil(logs.length / PAGE_SIZE));
  const pageLogs = logs.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  useEffect(() => {
    if (!activeWorkspaceId || !canViewAudit) return;
    let cancelled = false;
    const params: QueryAuditLogsParams = {
      ...(filters.action.trim() && { action: filters.action.trim() }),
      ...(filters.targetType.trim() && { targetType: filters.targetType.trim() }),
      ...(filters.from && { from: toIsoDate(filters.from) }),
      ...(filters.to && { to: toIsoDate(filters.to) }),
    };
    setLoading(true);
    setError(null);
    setDismissed(false);
    apiClient.auditLogs.list(activeWorkspaceId, params).then(data => {
      if (cancelled) return;
      if (!Array.isArray(data)) throw new Error('Invalid audit log response');
      setLogs(data);
      setPage(current => Math.min(current, Math.max(1, Math.ceil(data.length / PAGE_SIZE))));
    }).catch(err => {
      if (cancelled) return;
      setLogs([]);
      setError(getApiErrorMessage(err, 'Failed to load workspace audit logs'));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [activeWorkspaceId, canViewAudit, filters, revision, setPage]);

  const handleApplyFilters = (event: FormEvent) => {
    event.preventDefault();
    apply({ ...draft });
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
      {error && !dismissed && (
        <ErrorBanner
          title="Unable to load audit logs"
          message={error}
          onRetry={refresh}
          onDismiss={() => setDismissed(true)}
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
              onClick={refresh}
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
                value={draft.action}
                onChange={(e) => setDraft({ ...draft, action: e.target.value })}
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
                value={draft.targetType}
                onChange={(e) => setDraft({ ...draft, targetType: e.target.value })}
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
                value={draft.from}
                onChange={(e) => setDraft({ ...draft, from: e.target.value })}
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
                value={draft.to}
                onChange={(e) => setDraft({ ...draft, to: e.target.value })}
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
                onClick={() => apply({ ...DEFAULT_FILTERS })}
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
          ) : loading ? (
            <div role="status" className="p-5">
              <p>Loading audit logs…</p>
              <div aria-hidden="true"><TableSkeleton rows={6} /></div>
            </div>
          ) : error ? (
            dismissed && <p role="status" className="p-5">Audit logs unavailable. Refresh to try again.</p>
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
                  {pageLogs.map((log) => {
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
        {!error && logs.length > 0 && (
          <CardFooter>
            <nav aria-label="Audit log pages" className="flex flex-wrap items-center gap-3 text-xs text-slate-700">
              <span>{logs.length} entries</span>
              <button type="button" disabled={loading || page <= 1} onClick={() => setPage(page - 1)}
                className="rounded-lg border px-3 py-2 disabled:opacity-50">Previous</button>
              <span aria-live="polite">Page {page} / {totalPages}</span>
              <button type="button" disabled={loading || page >= totalPages} onClick={() => setPage(page + 1)}
                className="rounded-lg border px-3 py-2 disabled:opacity-50">Next</button>
            </nav>
          </CardFooter>
        )}
      </Card>
    </div>
  );
}

export default AuditLogsPage;