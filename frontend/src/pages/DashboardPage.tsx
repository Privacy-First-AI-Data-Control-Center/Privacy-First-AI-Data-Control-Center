import { RecentActivity } from '../components/RecentActivity';
import {useRefresh} from '../lib/live';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bell,
  Blocks,
  FlaskConical,
  Gauge,
  Laptop,
  LayoutDashboard,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime, formatNumber, formatRelativeTime } from '../lib/format';
import { hasPermission } from '../lib/rbac';
import type {
  DashboardActivity,
  DashboardAlerts,
  DashboardOverview,
  DashboardPolicyPerformance,
  DashboardRisk,
  DashboardSensitiveData,
  EventStatistics,
  RuleEffect,
} from '../types/api';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorBanner,
  PolicyEffectBadge,
  ReadOnlyNotice,
  RoleBadge,
  SeverityBadge,
  StatCard,
  StatGridSkeleton,
  StatusBadge,
  TableSkeleton,
} from '../components/ui';

interface DashboardData {
  overview: DashboardOverview | null;
  activity: DashboardActivity | null;
  risk: DashboardRisk | null;
  sensitiveData: DashboardSensitiveData | null;
  alerts: DashboardAlerts | null;
  policyPerformance: DashboardPolicyPerformance | null;
  eventStats: EventStatistics | null;
}

const EMPTY_DATA: DashboardData = {
  overview: null,
  activity: null,
  risk: null,
  sensitiveData: null,
  alerts: null,
  policyPerformance: null,
  eventStats: null,
};

const POLICY_EFFECTS: readonly RuleEffect[] = [
  'ALLOW',
  'WARN',
  'REQUIRE_APPROVAL',
  'REDACT',
  'BLOCK',
];

const EFFECT_BAR_COLORS: Record<RuleEffect, string> = {
  ALLOW: 'bg-emerald-500',
  WARN: 'bg-amber-500',
  REQUIRE_APPROVAL: 'bg-orange-500',
  REDACT: 'bg-violet-500',
  BLOCK: 'bg-rose-500',
};

function formatShortDay(dateKey: string): string {
  const parsed = new Date(`${dateKey}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return dateKey.slice(-5);
  }
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
  }).format(parsed);
}

function getDecisionCount(
  byDecision: Record<string, number> | undefined,
  effect: RuleEffect,
): number {
  if (!byDecision) return 0;
  if (typeof byDecision[effect] === 'number') {
    return byDecision[effect];
  }
  const lower = effect.toLowerCase();
  for (const [key, value] of Object.entries(byDecision)) {
    if (key.toLowerCase() === lower && typeof value === 'number') {
      return value;
    }
  }
  return 0;
}

export function DashboardPage() {
  const { activeWorkspace, activeWorkspaceId, activeRole } = useWorkspace();

  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<DashboardData>(EMPTY_DATA);
  const [loading, setLoading] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [failedSections, setFailedSections] = useState<string[]>([]);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null);

  const loadDashboard = useCallback(
    async (workspaceId: number, isManualRefresh = false) => {
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setFatalError(null);

      const results = await Promise.allSettled([
        apiClient.dashboard.overview(workspaceId),
        apiClient.dashboard.activity(workspaceId),
        apiClient.dashboard.risk(workspaceId),
        apiClient.dashboard.sensitiveData(workspaceId),
        apiClient.dashboard.alerts(workspaceId),
        apiClient.dashboard.policyPerformance(workspaceId),
        apiClient.events.statistics(workspaceId),
      ]);

      const labels = [
        'Overview KPIs',
        '7-Day Activity',
        'Risk Findings',
        'Sensitive Data',
        'Alerts Summary',
        'Policy Performance',
        'Event Statistics',
      ];

      const failures: string[] = [];
      let firstErrorMessage = 'Unable to load workspace dashboard telemetry.';

      results.forEach((result, idx) => {
        if (result.status === 'rejected') {
          failures.push(labels[idx]);
          if (failures.length === 1) {
            firstErrorMessage = getApiErrorMessage(result.reason, firstErrorMessage);
          }
        }
      });

      const nextData: DashboardData = {
        overview: results[0].status === 'fulfilled' ? results[0].value : null,
        activity: results[1].status === 'fulfilled' ? results[1].value : null,
        risk: results[2].status === 'fulfilled' ? results[2].value : null,
        sensitiveData: results[3].status === 'fulfilled' ? results[3].value : null,
        alerts: results[4].status === 'fulfilled' ? results[4].value : null,
        policyPerformance: results[5].status === 'fulfilled' ? results[5].value : null,
        eventStats: results[6].status === 'fulfilled' ? results[6].value : null,
      };

      setData(nextData);
      setFailedSections(failures);
      if (failures.length === results.length) {
        setFatalError(firstErrorMessage);
      }
      setLastRefreshedAt(new Date());
      setLoading(false);
      setRefreshing(false);
    },
    [],
  );

  useEffect(() => {
    if (!activeWorkspaceId) {
      setData(EMPTY_DATA);
      setFailedSections([]);
      setFatalError(null);
      return;
    }

    let cancelled = false;
    const run = async () => {
      if (cancelled) return;
      await loadDashboard(activeWorkspaceId, false);
    };
    void run();

    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, loadDashboard]);
  useRefresh(()=>{if(activeWorkspaceId&&!loading&&!refreshing)void loadDashboard(activeWorkspaceId,true)},30000);

  const dailySeries = useMemo(() => {
    const perDay = data.activity?.last7Days?.perDay ?? {};
    const entries = Object.entries(perDay).sort(([a], [b]) => a.localeCompare(b));
    const maxCount = entries.reduce((max, [, count]) => Math.max(max, Number(count) || 0), 0);
    return { entries, maxCount };
  }, [data.activity]);

  const categoryPills = useMemo(() => {
    const perCategory = data.activity?.last7Days?.perCategory;
    if (perCategory && Object.keys(perCategory).length > 0) {
      return Object.entries(perCategory)
        .map(([category, count]) => ({ category, count: Number(count) || 0 }))
        .sort((a, b) => b.count - a.count);
    }
    if (data.eventStats?.byCategory?.length) {
      return data.eventStats.byCategory
        .map((item) => ({ category: item.category, count: Number(item.count) || 0 }))
        .sort((a, b) => b.count - a.count);
    }
    return [];
  }, [data.activity, data.eventStats]);

  const sensitiveTypes = useMemo(() => {
    const byType = data.sensitiveData?.byType;
    if (!byType) return [];
    return Object.entries(byType)
      .map(([type, count]) => ({ type, count: Number(count) || 0 }))
      .sort((a, b) => b.count - a.count);
  }, [data.sensitiveData]);

  if (!activeWorkspaceId || !activeWorkspace) {
    return (
      <EmptyState
        icon={<LayoutDashboard className="h-5 w-5" />}
        title="No workspace selected"
        description="Select or create a workspace from the sidebar to monitor privacy telemetry, alerts, and policy performance."
      />
    );
  }

  const totalEvents = data.overview?.events?.total ?? data.eventStats?.totalEvents ?? 0;
  const last24Hours = data.overview?.events?.last24Hours ?? 0;
  const openAlerts = data.overview?.openAlerts ?? data.alerts?.byStatus?.open ?? 0;
  const openFindings = data.overview?.openFindings ?? data.sensitiveData?.totalFindings ?? 0;
  const highRiskFindings = data.overview?.highRiskFindings ?? 0;
  const activeIntegrations = data.overview?.activeIntegrations ?? 0;
  const avgLatencyMs = data.policyPerformance?.averageLatencyMs;
  const totalDecisions = data.policyPerformance?.totalDecisions ?? 0;

  const canManageDevices = hasPermission(activeRole, 'devices:manage');
  const canManagePolicies = hasPermission(activeRole, 'policies:manage');
  const canSimulatePolicies = hasPermission(activeRole, 'policies:simulate');
  const canTriageAlerts = hasPermission(activeRole, 'alerts:triage');

  return (
    <div className="space-y-6">
      {activeRole === 'VIEWER' && <ReadOnlyNotice role={activeRole} />}

      {/* Compact Workspace Status & Refresh Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-white px-4 py-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-600">
          <span className="font-semibold text-slate-900">{activeWorkspace.name}</span>
          <RoleBadge role={activeRole} />
          {data.overview?.events?.lastEventAt && (
            <span className="text-slate-500">
              Last event:{' '}
              <span
                className="font-medium text-slate-700"
                title={formatDateTime(data.overview.events.lastEventAt)}
              >
                {formatRelativeTime(data.overview.events.lastEventAt)}
              </span>
            </span>
          )}
          {lastRefreshedAt && (
            <span className="hidden text-slate-400 sm:inline">
              · Updated {formatRelativeTime(lastRefreshedAt)}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => { setRevision(n => n + 1); void loadDashboard(activeWorkspaceId, true); }}
          disabled={loading || refreshing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Fatal or Partial Degradation Notice */}
      {fatalError ? (
        <ErrorBanner
          title="Unable to load workspace overview"
          message={fatalError}
          onRetry={() => void loadDashboard(activeWorkspaceId, true)}
        />
      ) : (
        failedSections.length > 0 && (
          <ErrorBanner
            title="Partial telemetry degradation"
            message={`Some dashboard sections could not be refreshed (${failedSections.join(', ')}). Available panels remain active.`}
            onRetry={() => void loadDashboard(activeWorkspaceId, true)}
            onDismiss={() => setFailedSections([])}
          />
        )
      )}

      <RecentActivity key={activeWorkspaceId} workspace={activeWorkspaceId} revision={revision} />

      {/* Top KPI Row */}
      {loading ? (
        <StatGridSkeleton count={5} />
      ) : (
        <section
          aria-label="Workspace key performance indicators"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
        >
          <StatCard
            label="Total Events"
            value={formatNumber(totalEvents)}
            subtitle={`${formatNumber(last24Hours)} in last 24h`}
            tone="indigo"
            icon={<Activity className="h-5 w-5" />}
          />
          <StatCard
            label="Open Alerts"
            value={formatNumber(openAlerts)}
            subtitle={
              data.alerts
                ? `${formatNumber(data.alerts.bySeverity?.critical ?? 0)} critical · ${formatNumber(data.alerts.byStatus?.acknowledged ?? 0)} ack`
                : 'Active security alerts'
            }
            tone={openAlerts > 0 ? 'rose' : 'emerald'}
            icon={<Bell className="h-5 w-5" />}
          />
          <StatCard
            label="Open Findings"
            value={formatNumber(openFindings)}
            subtitle={`${formatNumber(highRiskFindings)} high-risk`}
            tone={highRiskFindings > 0 ? 'amber' : 'default'}
            icon={<ShieldAlert className="h-5 w-5" />}
          />
          <StatCard
            label="Active Integrations"
            value={formatNumber(activeIntegrations)}
            subtitle="Connected AI tools"
            tone="emerald"
            icon={<Blocks className="h-5 w-5" />}
          />
          <StatCard
            label="Policy Avg Latency"
            value={
              avgLatencyMs !== undefined && avgLatencyMs !== null
                ? `${Math.round(avgLatencyMs * 10) / 10} ms`
                : '—'
            }
            subtitle={`${formatNumber(totalDecisions)} decisions evaluated`}
            tone="indigo"
            icon={<Gauge className="h-5 w-5" />}
          />
        </section>
      )}

      {/* 7-Day Activity Bar Chart + Policy Decisions Breakdown */}
      {loading ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <TableSkeleton rows={4} />
          </div>
          <div className="lg:col-span-5">
            <TableSkeleton rows={5} />
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* 7-Day Activity & Categories */}
          <Card className="lg:col-span-7">
            <CardHeader
              title="7-Day Telemetry Activity"
              subtitle={
                data.activity
                  ? `${formatNumber(data.activity.last7Days?.total ?? 0)} sanitized events recorded over the past 7 days`
                  : 'Daily metadata-only event volume'
              }
              action={
                <Link
                  to="/events"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-500"
                >
                  Explore stream
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              }
            />
            <CardContent className="space-y-5">
              {dailySeries.entries.length === 0 ? (
                <EmptyState
                  icon={<Activity className="h-5 w-5" />}
                  title="No 7-day activity yet"
                  description="Sanitized telemetry bars will appear here once enrolled local agents start syncing metadata."
                  className="py-8"
                />
              ) : (
                <div
                  role="img"
                  aria-label="7-day event activity bar chart"
                  className="flex h-48 items-end gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 pb-3 pt-6 sm:gap-3 sm:px-4"
                >
                  {dailySeries.entries.map(([day, rawCount]) => {
                    const count = Number(rawCount) || 0;
                    const pct =
                      dailySeries.maxCount > 0
                        ? Math.round((count / dailySeries.maxCount) * 100)
                        : 0;
                    const barHeight = count > 0 ? Math.max(pct, 8) : 3;

                    return (
                      <div
                        key={day}
                        className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end"
                        title={`${day}: ${formatNumber(count)} events`}
                      >
                        <span className="mb-1.5 text-[11px] font-semibold tabular-nums text-slate-600 group-hover:text-indigo-700">
                          {formatNumber(count)}
                        </span>
                        <div className="flex w-full flex-1 items-end justify-center">
                          <div
                            style={{ height: `${barHeight}%` }}
                            className={`w-full max-w-[42px] rounded-t-md transition-all ${
                              count > 0
                                ? 'bg-indigo-500 group-hover:bg-indigo-600'
                                : 'bg-slate-200'
                            }`}
                          />
                        </div>
                        <span className="mt-2 truncate text-[10px] font-medium text-slate-500">
                          {formatShortDay(day)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Events by Category Pills */}
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Events by Category
                </p>
                {categoryPills.length === 0 ? (
                  <p className="mt-2 text-xs text-slate-400">
                    No category distribution recorded yet.
                  </p>
                ) : (
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {categoryPills.map(({ category, count }) => (
                      <Badge key={category} variant="indigo" size="md">
                        <span>{category}</span>
                        <span className="rounded bg-indigo-100/90 px-1.5 py-0.2 font-mono text-[11px] font-semibold text-indigo-800">
                          {formatNumber(count)}
                        </span>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Policy Decisions & Alert Status Summary */}
          <div className="space-y-6 lg:col-span-5">
            <Card>
              <CardHeader
                title="Policy Decisions Breakdown"
                subtitle={`${formatNumber(totalDecisions)} total evaluations`}
                action={
                  <Link
                    to="/policies"
                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-500"
                  >
                    Policies
                  </Link>
                }
              />
              <CardContent className="space-y-3">
                {POLICY_EFFECTS.map((effect) => {
                  const count = getDecisionCount(
                    data.policyPerformance?.byDecision,
                    effect,
                  );
                  const pct =
                    totalDecisions > 0 ? Math.round((count / totalDecisions) * 100) : 0;

                  return (
                    <div key={effect} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <PolicyEffectBadge effect={effect} />
                        <span className="font-mono text-xs font-semibold tabular-nums text-slate-700">
                          {formatNumber(count)}{' '}
                          <span className="font-normal text-slate-400">({pct}%)</span>
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          style={{ width: `${count > 0 ? Math.max(pct, 2) : 0}%` }}
                          className={`h-full rounded-full transition-all ${EFFECT_BAR_COLORS[effect]}`}
                        />
                      </div>
                    </div>
                  );
                })}
              </CardContent>
            </Card>

            <Card>
              <CardHeader
                title="Alert Status Summary"
                subtitle={
                  data.alerts
                    ? `${formatNumber(data.alerts.total)} total workspace alerts`
                    : 'Security triage status'
                }
                action={
                  <Link
                    to="/alerts"
                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-500"
                  >
                    Open Triage
                  </Link>
                }
              />
              <CardContent className="space-y-4">
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="rounded-lg border border-slate-100 bg-slate-50/80 p-3 text-center">
                    <StatusBadge status="OPEN" />
                    <p className="mt-2 text-lg font-semibold tabular-nums text-slate-900">
                      {formatNumber(data.alerts?.byStatus?.open ?? openAlerts)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50/80 p-3 text-center">
                    <StatusBadge status="ACKNOWLEDGED" />
                    <p className="mt-2 text-lg font-semibold tabular-nums text-slate-900">
                      {formatNumber(data.alerts?.byStatus?.acknowledged ?? 0)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50/80 p-3 text-center">
                    <StatusBadge status="RESOLVED" />
                    <p className="mt-2 text-lg font-semibold tabular-nums text-slate-900">
                      {formatNumber(data.alerts?.byStatus?.resolved ?? 0)}
                    </p>
                  </div>
                </div>

                {data.alerts?.bySeverity && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['critical', 'high', 'medium', 'low', 'info'] as const).map(
                      (sev) => (
                        <span
                          key={sev}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-2 py-1 text-[11px] font-medium text-slate-700"
                        >
                          <SeverityBadge severity={sev} />
                          <span className="font-mono tabular-nums">
                            {formatNumber(data.alerts?.bySeverity?.[sev] ?? 0)}
                          </span>
                        </span>
                      ),
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* Recent Safe Events + Top Risk Findings */}
      {!loading && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Recent Safe Events Table */}
          <Card className="lg:col-span-7">
            <CardHeader
              title="Recent Safe Events"
              subtitle="Latest sanitized telemetry metadata (raw secrets, paths, and commands stripped locally)"
              action={
                <Link
                  to="/events"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                >
                  View all events
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              }
            />
            <CardContent className="p-0">
              {!data.activity?.recentEvents?.length ? (
                <div className="p-5">
                  <EmptyState
                    icon={<ShieldCheck className="h-5 w-5" />}
                    title="No recent safe events"
                    description="Enrolled workstations have not reported sanitized AI tool events yet."
                    className="py-8"
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                    <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Time</th>
                        <th className="px-4 py-3">Severity</th>
                        <th className="px-4 py-3">Event</th>
                        <th className="px-4 py-3">Device</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.activity.recentEvents.slice(0, 8).map((ev) => (
                        <tr
                          key={ev.id}
                          className="transition-colors hover:bg-slate-50/80"
                        >
                          <td
                            className="whitespace-nowrap px-4 py-3 text-slate-500"
                            title={formatDateTime(ev.occurredAt)}
                          >
                            {formatRelativeTime(ev.occurredAt)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3">
                            <SeverityBadge severity={ev.severity} />
                          </td>
                          <td className="max-w-xs px-4 py-3">
                            <p className="truncate font-medium text-slate-900">
                              {ev.summary}
                            </p>
                            {ev.eventType?.code && (
                              <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                                {ev.eventType.code}
                              </p>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-600">
                            {ev.deviceId}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Top Risk Findings Card */}
          <Card className="lg:col-span-5">
            <CardHeader
              title="Top Risk Findings"
              subtitle={
                data.risk
                  ? `${formatNumber(data.risk.total)} total findings${
                      data.risk.averageScore !== null &&
                      data.risk.averageScore !== undefined
                        ? ` · Avg score ${data.risk.averageScore.toFixed(1)}`
                        : ''
                    }`
                  : 'Highest-risk privacy detections'
              }
            />
            <CardContent className="space-y-4">
              {!data.risk?.topRisks?.length ? (
                <EmptyState
                  icon={<AlertTriangle className="h-5 w-5" />}
                  title="No elevated risk findings"
                  description="High-risk policy detections and sensitive-data exposures will surface here automatically."
                  className="py-8"
                />
              ) : (
                <ul className="space-y-3">
                  {data.risk.topRisks.slice(0, 5).map((finding) => (
                    <li
                      key={finding.id}
                      className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5 transition-colors hover:border-slate-300"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <SeverityBadge severity={finding.severity} />
                        <Badge variant="orange" className="font-mono">
                          Score {finding.riskScore}
                        </Badge>
                      </div>
                      <p className="mt-2 text-xs font-medium text-slate-900">
                        {finding.explanation ||
                          finding.event?.summary ||
                          'Policy risk threshold exceeded'}
                      </p>
                      <p
                        className="mt-1 text-[11px] text-slate-500"
                        title={formatDateTime(finding.createdAt)}
                      >
                        Detected {formatRelativeTime(finding.createdAt)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}

              {sensitiveTypes.length > 0 && (
                <div className="border-t border-slate-100 pt-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Sensitive Data Detections ({formatNumber(data.sensitiveData?.totalFindings ?? 0)})
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {sensitiveTypes.slice(0, 6).map(({ type, count }) => (
                      <Badge key={type} variant="purple">
                        {type}: {formatNumber(count)}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Quick Actions Row (Role-Aware Links) */}
      <section aria-label="Quick actions">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Quick Actions
          </h2>
          <span className="text-[11px] text-slate-400">
            Tailored to your <span className="font-semibold text-slate-600">{activeRole ?? 'VIEWER'}</span> permissions
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          <Link
            to="/devices"
            className="group flex items-start justify-between gap-3 rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs transition-all hover:border-indigo-300 hover:shadow-sm"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200/70">
                <Laptop className="h-4 w-4" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900 group-hover:text-indigo-700">
                  Devices &amp; Agents
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                  {canManageDevices
                    ? 'Enroll workstations & issue one-time pairing codes'
                    : 'Inspect enrolled workstations & agent status'}
                </p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-indigo-500" />
          </Link>

          <Link
            to="/policies"
            className="group flex items-start justify-between gap-3 rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs transition-all hover:border-indigo-300 hover:shadow-sm"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200/70">
                <ShieldAlert className="h-4 w-4" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900 group-hover:text-indigo-700">
                  Policies &amp; Rules
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                  {canManagePolicies
                    ? 'Author versioned guardrails & enforcement rules'
                    : 'Review active workspace privacy policies'}
                </p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-indigo-500" />
          </Link>

          <Link
            to="/simulator"
            className="group flex items-start justify-between gap-3 rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs transition-all hover:border-indigo-300 hover:shadow-sm"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600 ring-1 ring-violet-200/70">
                <FlaskConical className="h-4 w-4" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900 group-hover:text-indigo-700">
                  Policy Simulator
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                  {canSimulatePolicies
                    ? 'Dry-run synthetic tool actions before rollout'
                    : 'Inspect simulation presets (read-only)'}
                </p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-indigo-500" />
          </Link>

          <Link
            to="/alerts"
            className="group flex items-start justify-between gap-3 rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs transition-all hover:border-indigo-300 hover:shadow-sm"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-600 ring-1 ring-rose-200/70">
                <Bell className="h-4 w-4" />
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-900 group-hover:text-indigo-700">
                  Alerts &amp; Triage
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                  {canTriageAlerts
                    ? 'Acknowledge, assign, and resolve open incidents'
                    : 'Review active security alerts (read-only)'}
                </p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-indigo-500" />
          </Link>
        </div>
      </section>
    </div>
  );
}

export default DashboardPage;