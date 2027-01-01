import {useLocation} from 'react-router-dom';
import {toolNames} from '../lib/tools';
import {useRefresh} from '../lib/live';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  Filter,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime, formatNumber, formatRelativeTime } from '../lib/format';
import type {
  EventAttribute,
  EventStatistics,
  EventTimeline,
  EventType,
  QueryEventsParams,
  Severity,
  TelemetryEvent,
} from '../types/api';
import {
  Badge,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingState,
  Modal,
  PolicyEffectBadge,
  ReadOnlyNotice,
  SeverityBadge,
  TableSkeleton,
} from '../components/ui';

const SEVERITY_OPTIONS: readonly Severity[] = [
  'INFO',
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
];

const PAGE_SIZE = 20;

const SAFE_ATTRIBUTE_LABELS: Record<string, string> = {
  enforcement:'Enforcement signal',policyVersion:'Policy snapshot',
  ruleId:'Rule',policyVersionId:'Policy version',policyId:'Policy',connector:'AI tool',integration:'Integration',
  pathClass: 'Path Class',
  hostCategory: 'Host Category',
  commandRiskLevel: 'Command Risk Level',
  reasonCode: 'Reason Code',
  policyDecision: 'Policy Decision',
  redactionCount: 'Redaction Count',
  toolName: 'Tool Name',
  tool: 'Tool',
  operation: 'Operation',
  phase: 'Execution Phase',
  outcome: 'Outcome',
  errorCode: 'Safe Error Code',
  evaluationLatencyMs: 'Local Evaluation Latency (ms)',
  isSensitivePath: 'Sensitive Path Flag',
  policyName: 'Matched Policy',
  hookEventName: 'Hook Event',
  categories: 'Detected Categories',
};

function toIsoBoundary(dateValue: string, boundary: 'start' | 'end'): string | undefined {
  const trimmed = dateValue.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return boundary === 'start'
      ? `${trimmed}T00:00:00.000Z`
      : `${trimmed}T23:59:59.999Z`;
  }
  return trimmed;
}

function formatAttributeValue(attr: EventAttribute): string {
  if (attr.stringValue !== null && attr.stringValue !== undefined) {
    return attr.stringValue;
  }
  if (attr.numericValue !== null && attr.numericValue !== undefined) {
    return String(attr.numericValue);
  }
  if (attr.booleanValue !== null && attr.booleanValue !== undefined) {
    return attr.booleanValue ? 'true' : 'false';
  }
  return '—';
}

function field(event:TelemetryEvent,key:string){
 const attr=event.attributes?.find(a=>!a.isSensitive&&!a.isRedacted&&a.attributeKey===key);
 return attr?formatAttributeValue(attr):'';
}
function connector(event:TelemetryEvent){
 return field(event,'connector');
}
const enforcementSignals:Record<string,string>={
 monitor_only:'Monitoring only',deny_requested:'Denial requested',rewrite_requested:'Rewrite requested',not_attempted:'No enforcement attempted'
};
function Decision({event}:{event:TelemetryEvent}){
 const decision=field(event,'policyDecision');
 const reason=field(event,'reasonCode');
 const phase=field(event,'phase');
 const outcome=field(event,'outcome');
 const tool=connector(event);
 const signal=enforcementSignals[field(event,'enforcement')];
 const snapshot=field(event,'policyVersion');
 return <div className="mt-1 space-y-1 text-slate-600">
 <p>{tool&&toolNames[tool]} · {phase==='pre_execution'?'Attempted':phase||'Phase unknown'} · {outcome||'Outcome unreported'}</p>
 {signal&&<p>{signal}</p>}
 {snapshot&&<p>Policy snapshot: {snapshot}</p>}
 {decision&&<><p>Decision: {decision} · {reason||'Reason not supplied'}</p>
 <p>Rule #{field(event,'ruleId')||'—'} · Policy version #{field(event,'policyVersionId')||'—'}</p>
 <p>{decision==='BLOCK'?'Prevention not confirmed. Check the client and review this rule.':decision==='REQUIRE_APPROVAL'?'Check the approval inbox.':decision==='REDACT'?'Check the client; rewriting is not confirmed.':'Review the result in the client.'}</p></>}
 </div>
}
interface EventFilters {
  severity: '' | Severity;
  eventType: string;
  tool:string;
  outcome:string;
  deviceId: string;
  from: string;
  to: string;
}

const DEFAULT_FILTERS: EventFilters = {
  severity: '',
  eventType: '',
  tool:'',outcome:'',deviceId: '',
  from: '',
  to: '',
};

interface EventDetailState {
  summaryEvent: TelemetryEvent;
  fullEvent: TelemetryEvent | null;
  attributes: EventAttribute[];
  timeline: EventTimeline | null;
  loading: boolean;
  error: string | null;
}

export function EventsPage() {
  const { activeWorkspace, activeWorkspaceId, activeRole } = useWorkspace();

  const drill=useLocation().state;
  const [filters, setFilters] = useState<EventFilters>(()=>drill?.workspace===activeWorkspaceId?{...DEFAULT_FILTERS,deviceId:String(drill.device),tool:String(drill.tool)}:DEFAULT_FILTERS);
  const [page, setPage] = useState<number>(1);
  const [reloadCounter, setReloadCounter] = useState<number>(0);

  const [events, setEvents] = useState<TelemetryEvent[]>([]);
  const [meta, setMeta] = useState({
    total: 0,
    page: 1,
    limit: PAGE_SIZE,
    totalPages: 1,
  });
  const [stats, setStats] = useState<EventStatistics | null>(null);
  const [eventTypes, setEventTypes] = useState<EventType[]>([]);

  const [loading, setLoading] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Safe Event Detail Modal state
  const [detail, setDetail] = useState<EventDetailState | null>(null);

  // Load workspace event type catalog once per workspace (best-effort)
  useEffect(() => {
    if (!activeWorkspaceId) {
      setEventTypes([]);
      return;
    }
    let cancelled = false;
    const loadTypes = async () => {
      try {
        const list = await apiClient.events.eventTypes(activeWorkspaceId);
        if (!cancelled) {
          setEventTypes(Array.isArray(list) ? list : []);
        }
      } catch {
        // Non-critical autocomplete hint; ignore cleanly
      }
    };
    void loadTypes();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId]);

  useRefresh(()=>{if(!loading&&!refreshing)setReloadCounter(c=>c+1)},10000);
  // Fetch paginated events + statistics whenever workspace, filters, page, or refresh changes
  useEffect(() => {
    if (!activeWorkspaceId) {
      setEvents([]);
      setStats(null);
      setError(null);
      return;
    }

    let cancelled = false;
    const workspaceId = activeWorkspaceId;

    const queryParams: QueryEventsParams = {
      page,
      limit: PAGE_SIZE,
      ...(filters.severity ? { severity: filters.severity } : {}),
      ...(filters.eventType.trim() ? { eventType: filters.eventType.trim() } : {}),
      ...(filters.deviceId.trim() ? { deviceId: filters.deviceId.trim() } : {}),
      ...(toIsoBoundary(filters.from, 'start')
        ? { from: toIsoBoundary(filters.from, 'start') }
        : {}),
      ...(toIsoBoundary(filters.to, 'end')
        ? { to: toIsoBoundary(filters.to, 'end') }
        : {}),
    };

    const statsParams = {
      ...(queryParams.from ? { from: queryParams.from } : {}),
      ...(queryParams.to ? { to: queryParams.to } : {}),
    };

    const run = async () => {
      if (reloadCounter > 0) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      const [eventsRes, statsRes] = await Promise.allSettled([
        apiClient.events.list(workspaceId, queryParams),
        apiClient.events.statistics(
          workspaceId,
          Object.keys(statsParams).length > 0 ? statsParams : undefined,
        ),
      ]);

      if (cancelled) return;

      if (eventsRes.status === 'fulfilled') {
        const payload = eventsRes.value;
        try {
          const rows=Array.isArray(payload.data)?payload.data:[];
          setEvents(rows.filter(row=>(!filters.tool||connector(row)===filters.tool)&&(!filters.outcome||[field(row,'policyDecision'),field(row,'outcome'),field(row,'phase'),field(row,'enforcement')].includes(filters.outcome))));
        }catch{
          if(cancelled)return;
          setEvents([]);setError('Unable to verify activity details. Reconnect and refresh.');
        }
        setMeta({
          total: payload?.meta?.total ?? 0,
          page: payload?.meta?.page ?? page,
          limit: payload?.meta?.limit ?? PAGE_SIZE,
          totalPages: Math.max(1, payload?.meta?.totalPages ?? 1),
        });
      } else {
        setEvents([]);
        setError(
          getApiErrorMessage(eventsRes.reason, 'Failed to load sanitized telemetry events.'),
        );
      }

      if (statsRes.status === 'fulfilled') {
        setStats(statsRes.value);
      }

      setLoading(false);
      setRefreshing(false);
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, filters, page, reloadCounter]);

  const updateFilter = <K extends keyof EventFilters>(key: K, value: EventFilters[K]) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  };

  const handleResetFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setPage(1);
  };

  const handleRefresh = () => {
    setReloadCounter((c) => c + 1);
  };

  const openEventDetail = useCallback(
    async (eventItem: TelemetryEvent) => {
      if (!activeWorkspaceId) return;
      setDetail({
        summaryEvent: eventItem,
        fullEvent: null,
        attributes: eventItem.attributes ?? [],
        timeline: null,
        loading: true,
        error: null,
      });

      const [eventRes, attrsRes, timelineRes] = await Promise.allSettled([
        apiClient.events.get(activeWorkspaceId, eventItem.eventId),
        apiClient.events.attributes(activeWorkspaceId, eventItem.eventId),
        apiClient.events.timeline(activeWorkspaceId, eventItem.eventId),
      ]);

      const failures: string[] = [];
      const fullEvent =
        eventRes.status === 'fulfilled' ? eventRes.value : eventItem;
      if (eventRes.status === 'rejected') {
        failures.push(getApiErrorMessage(eventRes.reason, 'event metadata'));
      }

      const attributes =
        attrsRes.status === 'fulfilled'
          ? Array.isArray(attrsRes.value)
            ? attrsRes.value
            : []
          : (fullEvent.attributes ?? []);
      if (attrsRes.status === 'rejected') {
        failures.push(getApiErrorMessage(attrsRes.reason, 'attributes'));
      }

      const timeline =
        timelineRes.status === 'fulfilled' ? timelineRes.value : null;
      if (timelineRes.status === 'rejected') {
        failures.push(getApiErrorMessage(timelineRes.reason, 'timeline'));
      }

      setDetail({
        summaryEvent: eventItem,
        fullEvent,
        attributes,
        timeline,
        loading: false,
        error:
          failures.length === 3
            ? `Could not load full event inspection details: ${failures[0]}`
            : null,
      });
    },
    [activeWorkspaceId],
  );

  const hasActiveFilters = useMemo(
    () =>
      Boolean(
        filters.tool || filters.outcome || filters.severity ||
          filters.eventType.trim() ||
          filters.deviceId.trim() ||
          filters.from ||
          filters.to,
      ),
    [filters],
  );

  if (!activeWorkspaceId || !activeWorkspace) {
    return (
      <EmptyState
        icon={<Activity className="h-5 w-5" />}
        title="No workspace selected"
        description="Select or create a workspace to inspect sanitized AI telemetry events."
      />
    );
  }

  const rangeStart = meta.total === 0 ? 0 : (meta.page - 1) * meta.limit + 1;
  const rangeEnd = Math.min(meta.total, meta.page * meta.limit);

  const activeDetailEvent = detail?.fullEvent ?? detail?.summaryEvent ?? null;
  const detailOccurredAt =
    detail?.timeline?.occurredAt ??
    detail?.timeline?.occuredAt ??
    activeDetailEvent?.occurredAt ??
    null;
  const detailReceivedAt =
    detail?.timeline?.receivedAt ?? activeDetailEvent?.receivedAt ?? null;
  const detailSchemaVersion =
    detail?.timeline?.schemaVersion ?? activeDetailEvent?.schemaVersion ?? '—';

  return (
    <div className="space-y-6">
      {activeRole === 'VIEWER' && <ReadOnlyNotice role={activeRole} />}

      {/* Prominent Zero-Leak Telemetry Guarantee Banner */}
      <div
        role="region"
        aria-label="Zero-Leak Telemetry Guarantee"
        className="flex items-start gap-3.5 rounded-xl border border-emerald-200/90 bg-gradient-to-r from-emerald-50/90 via-teal-50/70 to-indigo-50/60 px-4 py-3.5 text-emerald-950 shadow-2xs"
      >
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-600/15 text-emerald-700 ring-1 ring-emerald-600/20">
          <ShieldCheck className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-semibold text-emerald-950">
              Zero-Leak Telemetry Guarantee
            </p>
            <Badge variant="success" size="sm">
              <Lock className="h-2.5 w-2.5" />
              Strict Allowlist
            </Badge>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-emerald-900">
            Metadata-only view: raw prompts, source code, file paths, shell commands,
            and secret values are stripped locally before leaving the developer
            workstation.
          </p>
        </div>
      </div>

      {/* Summary Stats Pills */}
      {stats && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/90 bg-white px-4 py-3 shadow-xs">
          <Badge variant="indigo" size="md">
            Total Events: {formatNumber(stats.totalEvents)}
          </Badge>

          {stats.bySeverity?.map((entry) => {
            const sevUpper = entry.severity.toUpperCase() as Severity;
            const isSelected = filters.severity === sevUpper;
            return (
              <button
                key={entry.severity}
                type="button"
                onClick={() =>
                  updateFilter('severity', isSelected ? '' : sevUpper)
                }
                title={`Filter by ${sevUpper} severity`}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs transition-all ${
                  isSelected
                    ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-500/20'
                    : 'border-slate-200 bg-slate-50/80 hover:border-slate-300'
                }`}
              >
                <SeverityBadge severity={entry.severity} />
                <span className="pr-1 font-mono text-[11px] font-semibold tabular-nums text-slate-700">
                  {formatNumber(Number(entry.count) || 0)}
                </span>
              </button>
            );
          })}

          {stats.byCategory?.length > 0 && (
            <span className="mx-1 hidden h-4 w-px bg-slate-200 sm:inline-block" />
          )}

          {stats.byCategory?.map((cat) => (
            <Badge key={cat.category} variant="neutral" size="md">
              {cat.category}:{' '}
              <span className="font-mono font-semibold">
                {formatNumber(Number(cat.count) || 0)}
              </span>
            </Badge>
          ))}
        </div>
      )}

      {/* Filter Bar & Paginated Events Table */}
      <Card>
        <CardHeader
          title="Safe Events Explorer"
          subtitle={`Allowlisted telemetry stream for ${activeWorkspace.name}`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleResetFilters}
                disabled={!hasActiveFilters}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
              <button
                type="button"
                onClick={handleRefresh}
                disabled={loading || refreshing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
            </div>
          }
        />

        {/* Filter Controls */}
        <div className="border-b border-slate-100 bg-slate-50/70 px-5 py-4">
          <div className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <Filter className="h-3 w-3" />
            Filter Telemetry · Tool and outcome filter the current page
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="text-xs">Outcome or decision<select aria-label="Outcome or decision" className="block w-full rounded border bg-white p-2" value={filters.outcome} onChange={e=>updateFilter('outcome',e.target.value)}><option value="">Any outcome</option>{['BLOCK','REQUIRE_APPROVAL','REDACT','WARN','ALLOW','pre_execution','completed','failed','success','failure','pending',...Object.keys(enforcementSignals)].map(value=><option key={value}>{value}</option>)}</select></label>
            <label className="text-xs">AI tool<select aria-label="AI tool" className="block w-full rounded border bg-white p-2" value={filters.tool} onChange={e=>updateFilter('tool',e.target.value)}><option value="">All tools</option>{Object.entries(toolNames).map(([id,name])=><option value={id} key={id}>{name}</option>)}</select></label>
            <div>
              <label
                htmlFor="events-filter-severity"
                className="block text-[11px] font-medium text-slate-600"
              >
                Severity
              </label>
              <select
                id="events-filter-severity"
                aria-label="Severity"
                value={filters.severity}
                onChange={(e) =>
                  updateFilter('severity', e.target.value as '' | Severity)
                }
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="">All Severities</option>
                {SEVERITY_OPTIONS.map((sev) => (
                  <option key={sev} value={sev}>
                    {sev}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="events-filter-type"
                className="block text-[11px] font-medium text-slate-600"
              >
                Action / event type
              </label>
              <input
                id="events-filter-type"
                type="text"
                list="workspace-event-types-list"
                value={filters.eventType}
                onChange={(e) => updateFilter('eventType', e.target.value)}
                placeholder="e.g., ai.tool.read"
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              {eventTypes.length > 0 && (
                <datalist id="workspace-event-types-list">
                  {eventTypes.map((et) => (
                    <option key={et.id} value={et.code}>
                      {et.category}
                    </option>
                  ))}
                </datalist>
              )}
            </div>

            <div>
              <label
                htmlFor="events-filter-device"
                className="block text-[11px] font-medium text-slate-600"
              >
                Device ID
              </label>
              <input
                id="events-filter-device"
                type="text"
                value={filters.deviceId}
                onChange={(e) => updateFilter('deviceId', e.target.value)}
                placeholder="e.g., dev-01"
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="events-filter-from"
                className="block text-[11px] font-medium text-slate-600"
              >
                From Date
              </label>
              <input
                id="events-filter-from"
                type="date"
                value={filters.from}
                onChange={(e) => updateFilter('from', e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="events-filter-to"
                className="block text-[11px] font-medium text-slate-600"
              >
                To Date
              </label>
              <input
                id="events-filter-to"
                type="date"
                value={filters.to}
                onChange={(e) => updateFilter('to', e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>
        </div>

        <CardContent className="p-0">
          {error && (
            <div className="p-5">
              <ErrorBanner
                title="Unable to load telemetry events"
                message={error}
                onRetry={handleRefresh}
              />
            </div>
          )}

          {loading ? (
            <div className="p-5">
              <TableSkeleton rows={6} />
            </div>
          ) : !error && events.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<Activity className="h-5 w-5" />}
                title={
                  hasActiveFilters
                    ? 'No matches on this page'
                    : 'No sanitized events recorded yet'
                }
                description={
                  hasActiveFilters
                    ? 'Try widening your date range or clearing the severity, event type, or device ID filters.'
                    : 'Once enrolled local agents observe AI tool activity, strictly allowlisted metadata events will appear here.'
                }
                action={
                  hasActiveFilters ? (
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Reset Filters
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            !error && (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                  <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Timestamp</th>
                      <th className="px-4 py-3">Severity</th>
                      <th className="px-4 py-3">Event Type</th>
                      <th className="px-4 py-3">Sanitized Summary</th>
                      <th className="px-4 py-3">Device ID</th>
                      <th className="px-4 py-3">Confidence</th>
                      <th className="px-5 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {events.map((ev) => (
                      <tr
                        key={ev.eventId || ev.id}
                        className="transition-colors hover:bg-slate-50/80"
                      >
                        <td className="whitespace-nowrap px-5 py-3.5">
                          <p className="font-medium text-slate-800">
                            {formatDateTime(ev.occurredAt)}
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            {formatRelativeTime(ev.occurredAt)}
                          </p>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <SeverityBadge severity={ev.severity} />
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <p className="font-mono text-[11px] font-semibold text-slate-800">
                            {ev.eventType?.code ?? 'telemetry.event'}
                          </p>
                          {ev.eventType?.category && (
                            <p className="mt-0.5 text-[11px] text-slate-500">
                              {ev.eventType.category}
                            </p>
                          )}
                        </td>
                        <td className="max-w-md px-4 py-3.5">
                          <button
                            type="button"
                            onClick={() => void openEventDetail(ev)}
                            className="text-left font-medium text-slate-900 hover:text-indigo-600"
                          >
                            {ev.summary}
                          </button>
                          <Decision event={ev}/>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5 font-mono text-[11px] text-slate-600">
                          Device #{ev.deviceId}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3.5">
                          <Badge variant="neutral">{ev.confidence || '—'}</Badge>
                        </td>
                        <td className="whitespace-nowrap px-5 py-3.5 text-right">
                          <button
                            type="button"
                            onClick={() => void openEventDetail(ev)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition-colors hover:border-indigo-200 hover:bg-indigo-50"
                          >
                            <Eye className="h-3 w-3" />
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </CardContent>

        {/* Pagination Footer */}
        {!loading && !error && meta.total > 0 && (
          <CardFooter className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <p>
              {events.length} matches · Scanned{' '}
              <span className="font-semibold text-slate-900">
                {formatNumber(rangeStart)}–{formatNumber(rangeEnd)}
              </span>{' '}
              of{' '}
              <span className="font-semibold text-slate-900">
                {formatNumber(meta.total)}
              </span>{' '}
              safe events
            </p>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={meta.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Previous
              </button>
              <span className="px-1 font-mono text-[11px] text-slate-500">
                Page {meta.page} / {meta.totalPages}
              </span>
              <button
                type="button"
                disabled={meta.page >= meta.totalPages}
                onClick={() => setPage((p) => Math.min(meta.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </CardFooter>
        )}
      </Card>

      {/* Safe Event Detail Modal */}
      <Modal
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        size="xl"
        title={
          activeDetailEvent ? (
            <span className="flex flex-wrap items-center gap-2.5">
              <span>Safe Event Inspection</span>
              <SeverityBadge severity={activeDetailEvent.severity} size="md" />
            </span>
          ) : (
            'Safe Event Inspection'
          )
        }
        subtitle={
          activeDetailEvent
            ? `Event ID: ${activeDetailEvent.eventId} · Device: ${activeDetailEvent.deviceId}`
            : undefined
        }
        footer={
          <button
            type="button"
            onClick={() => setDetail(null)}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Close
          </button>
        }
      >
        {detail && activeDetailEvent && (
          <div className="space-y-5">
            {detail.loading ? (
              <LoadingState
                compact
                label="Loading allowlisted event attributes and latency timeline…"
              />
            ) : (
              <>
                {detail.error && (
                  <ErrorBanner
                    title="Partial event inspection"
                    message={detail.error}
                  />
                )}

                {/* Sanitized Event Summary */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Sanitized Metadata Summary
                  </p>
                  <p className="mt-1.5 text-sm font-medium text-slate-900">
                    {activeDetailEvent.summary}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                    {activeDetailEvent.eventType?.code && (
                      <Badge variant="indigo" className="font-mono">
                        {activeDetailEvent.eventType.code}
                      </Badge>
                    )}
                    {activeDetailEvent.eventType?.category && (
                      <Badge variant="neutral">
                        {activeDetailEvent.eventType.category}
                      </Badge>
                    )}
                    <Badge variant="neutral">
                      Confidence: {activeDetailEvent.confidence || '—'}
                    </Badge>
                    {activeDetailEvent.eventSource?.sourceKind && (
                      <Badge variant="info">
                        Source: {activeDetailEvent.eventSource.sourceKind}
                        {activeDetailEvent.eventSource.sourceVersion
                          ? ` v${activeDetailEvent.eventSource.sourceVersion}`
                          : ''}
                      </Badge>
                    )}
                  </div>
                </div>

                {/* Ingestion Timeline & Schema Version */}
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                    <Clock className="h-4 w-4 text-indigo-600" />
                    Ingestion Timeline &amp; Latency
                  </div>
                  <dl className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-[11px] font-medium text-slate-500">
                        Occurred At
                      </dt>
                      <dd className="mt-1 font-medium text-slate-900">
                        {formatDateTime(detailOccurredAt)}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-[11px] font-medium text-slate-500">
                        Received At
                      </dt>
                      <dd className="mt-1 font-medium text-slate-900">
                        {formatDateTime(detailReceivedAt)}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-indigo-50/70 p-3">
                      <dt className="text-[11px] font-medium text-indigo-700">
                        Ingestion Latency
                      </dt>
                      <dd className="mt-1 font-mono text-sm font-semibold text-indigo-950">
                        {detail.timeline?.latencyMs !== undefined &&
                        detail.timeline?.latencyMs !== null
                          ? `${formatNumber(detail.timeline.latencyMs)} ms`
                          : '—'}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-[11px] font-medium text-slate-500">
                        Schema Version
                      </dt>
                      <dd className="mt-1 font-mono font-semibold text-slate-900">
                        {detailSchemaVersion}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Allowlisted Safe Attributes */}
                <div>
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                      Allowlisted Safe Attributes ({detail.attributes.length})
                    </h4>
                    <span className="text-[11px] text-slate-500">
                      Only coarse classifications &amp; policy codes — zero raw content
                    </span>
                  </div>

                  {detail.attributes.length === 0 ? (
                    <EmptyState
                      icon={<Lock className="h-4 w-4" />}
                      title="No additional attributes attached"
                      description="This event contains only top-level sanitized telemetry fields."
                      className="py-6"
                    />
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                        <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          <tr>
                            <th className="px-4 py-2.5">Attribute</th>
                            <th className="px-4 py-2.5">Allowlisted Value</th>
                            <th className="px-4 py-2.5">Type</th>
                            <th className="px-4 py-2.5">Privacy Flags</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {detail.attributes.filter(attr=>!attr.isRedacted&&(!attr.isSensitive||attr.attributeKey==='pathClass')&&Object.hasOwn(SAFE_ATTRIBUTE_LABELS,attr.attributeKey)).map((attr) => {
                            const val = formatAttributeValue(attr);
                            const label = SAFE_ATTRIBUTE_LABELS[attr.attributeKey];
                            const isPolicyDecision =
                              attr.attributeKey === 'policyDecision' && val !== '—';

                            return (
                              <tr key={attr.id}>
                                <td className="whitespace-nowrap px-4 py-2.5">
                                  <p className="font-mono text-[11px] font-semibold text-slate-900">
                                    {attr.attributeKey}
                                  </p>
                                  {label && (
                                    <p className="text-[11px] text-slate-500">{label}</p>
                                  )}
                                </td>
                                <td className="px-4 py-2.5">
                                  {isPolicyDecision ? (
                                    <PolicyEffectBadge effect={val} />
                                  ) : (
                                    <span className="font-mono text-xs font-medium text-slate-800">
                                      {val}
                                    </span>
                                  )}
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-slate-500">
                                  {attr.valueType}
                                </td>
                                <td className="whitespace-nowrap px-4 py-2.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {attr.isRedacted && (
                                      <Badge variant="purple">Redacted</Badge>
                                    )}
                                    {attr.isSensitive && (
                                      <Badge variant="warning">Sensitive Class</Badge>
                                    )}
                                    {!attr.isRedacted && !attr.isSensitive && (
                                      <Badge variant="success">Safe Metadata</Badge>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

export default EventsPage;
