import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiClient } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { PaginatedEventsResponse } from '../types/api';
import { ActivityScope, PrivacyActivity } from './PrivacyActivity';
import { SeverityBadge } from './ui';

export function RecentActivity({ workspace, revision }: { workspace: number; revision: number }) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<PaginatedEventsResponse>();
  const [checked, setChecked] = useState<Date>();
  const [stale, setStale] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let pending: symbol | undefined;
    function pause() {
      pending = undefined;
      setStale(true);
    }
    async function refresh() {
      if (!navigator.onLine || document.hidden) return pause();
      if (pending) return;
      const request = Symbol();
      pending = request;
      try {
        const data = await apiClient.events.list(workspace, { page, limit: 5 });
        if (request !== pending) return;
        if (!Array.isArray(data?.data) || data.meta?.page !== page) throw new Error();
        setResult(data);
        setChecked(new Date());
        setStale(false);
      } catch {
        if (request === pending) setStale(true);
      } finally {
        if (request === pending) pending = undefined;
      }
    }
    void refresh();
    const timer = setInterval(refresh, 10000);
    window.addEventListener('offline', pause);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      pending = undefined;
      clearInterval(timer);
      window.removeEventListener('offline', pause);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [workspace, page, retry, revision]);

  function go(next: number) {
    setResult(undefined);
    setChecked(undefined);
    setStale(false);
    setPage(next);
  }

  const button = 'rounded-lg border border-slate-200 px-3 py-2 font-semibold disabled:opacity-50';
  return <section className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-700 shadow-xs sm:p-5">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-semibold text-slate-900">Recent privacy activity</h2>
      <Link className="font-semibold text-indigo-700" to="/events">All activity →</Link>
    </div>
    <ActivityScope />
    <div className="mt-2 flex flex-wrap items-center gap-2 text-slate-500">
      {checked && <span>Checked {formatDateTime(checked)}</span>}
      {stale ? <>
        <span role="status" className="text-amber-800">{result ? 'Activity is stale.' : 'Activity unavailable.'} Refresh failed or paused.</span>
        <button className={button} onClick={() => setRetry(n => n + 1)}>Retry activity</button>
      </> : result ? 'Updates every 10 seconds while visible' : 'Loading activity…'}
      {page > 1 && <button className={button} onClick={() => go(1)}>Latest</button>}
    </div>
    {result && <>
      <ol className="divide-y divide-slate-200">
        {result.data.map(event => <li key={event.eventId} className="py-4 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={event.severity} />
            <Link to="/events" state={{ workspace, eventId: event.eventId }}
              className="font-semibold text-indigo-700 hover:underline">{event.summary || event.eventType?.code || 'Inspect event'}</Link>
            <span>Device #{event.deviceId} · {formatDateTime(event.occurredAt)}</span>
          </div>
          <PrivacyActivity event={event} />
        </li>)}
      </ol>
      {!result.data.length && <p className="py-4">No activity reported on this page.</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
        <button className={button} disabled={page === 1} onClick={() => go(page - 1)}>Newer</button>
        <span>Page {page} of {Math.max(1, result.meta.totalPages)} · {result.meta.total} events</span>
        <button className={button} disabled={page >= result.meta.totalPages} onClick={() => go(page + 1)}>Older</button>
      </div>
    </>}
  </section>;
}