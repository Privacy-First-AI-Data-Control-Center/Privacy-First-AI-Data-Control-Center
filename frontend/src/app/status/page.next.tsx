import { Suspense } from 'react';
import { PublicFrame } from '../PublicFrame';
export const metadata = { title: 'Service status' };
export const dynamic = 'force-dynamic';

async function check(name: 'live' | 'ready') {
  try {
    const origin = process.env.PFAI_API_ORIGIN || 'http://127.0.0.1:8080';
    const response = await fetch(`${origin}/api/v1/health/${name}`, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) return false;
    const data = await response.json();
    return data.status === 'ok' && (name === 'live' || data.database === 'up');
  } catch {
    return false;
  }
}
async function Checks() {
  const [api, db] = await Promise.all([check('live'), check('ready')]);
  return (
    <ul data-check className="divide-y divide-slate-200" aria-live="polite">
      {['API', 'Database'].map((name, i) => {
        const ready = i ? db : api;
        return (
          <li className="flex items-center gap-3 py-4 font-semibold" key={name}>
            <span
              aria-hidden
              className={`size-3 rounded-full ${ready ? 'bg-emerald-600' : 'bg-amber-600'}`}
            />
            {`${name} ${ready ? 'ready' : 'unavailable'}`}
          </li>
        );
      })}
    </ul>
  );
}
export default function Status() {
  const now = new Date().toISOString();
  return (
    <PublicFrame>
      <h1 className="text-3xl font-bold tracking-tight">Service status</h1>
      <p className="mt-3 text-slate-600">
        Checked at <time dateTime={now}>{now.slice(11, 19)} UTC</time>. Device
        protection is shown separately in Devices.
      </p>
      <section className="my-6 rounded-2xl border border-slate-200 bg-white px-6 py-3 shadow-sm">
        <Suspense
          fallback={
            <p role="status" className="py-4">
              Checking services…
            </p>
          }
        >
          <Checks />
        </Suspense>
      </section>
      <a
        className="text-sm font-semibold text-blue-800 underline"
        href="/status"
      >
        Check again
      </a>
    </PublicFrame>
  );
}
