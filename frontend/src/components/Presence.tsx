import { Link } from 'react-router-dom';
import { useLive } from '../lib/live';
import { toolNames } from '../lib/tools';
import { useWorkspace } from '../context/WorkspaceContext';
import type { Device } from '../types/api';

interface Tool {
  id: string;
  version: string | null;
  state: string;
  lastEvent: string | null;
  scope: string;
}
interface Agent {
  deviceId: string;
  updatedAt: string;
  agentVersion: string;
  version: string | null;
  desiredVersion: string | null;
  tools: Tool[];
  backlog: number;
  detector: boolean;
  sync: string;
}
const states: Record<string, string> = {
  missing: 'Not detected',
  detected: 'Detected · not configured',
  configured: 'Configured · enforcement unverified',
  monitoring: 'Monitoring only',
  verified: 'Enforcement verified by agent',
  broken: 'Broken · repair on desktop',
  unsupported: 'Unsupported',
};
function contact(time: string | null) {
  return time && Number.isFinite(Date.parse(time))
    ? new Date(time).toLocaleString()
    : 'Not reported';
}
export function Presence({ devices, compact = false }: { devices?: Device[]; compact?: boolean }) {
  const { activeWorkspaceId } = useWorkspace();
  const { data, stale, checked, refresh } = useLive<Agent>(
    activeWorkspaceId ? `/workspaces/${activeWorkspaceId}/presence` : null,
  );
  const inventory = useLive<Device>(
    activeWorkspaceId && !devices ? `/workspaces/${activeWorkspaceId}/devices` : null,
    30000,
  );
  const list = devices ?? inventory.data;
  return (
    <section className="phone-card">
      <div className="flex flex-wrap gap-2 justify-between items-center">
        <h2>{compact ? 'Policy acknowledgments' : 'Computer status'}</h2>
        <button onClick={refresh}>Check status</button>
      </div>
      {!compact && (
        <p>
          On your computer, choose Connect. Scan the QR with your camera or open the pairing link on
          that computer. Compare the phrase before approving. Select and test tools on the desktop.
        </p>
      )}
      <p role="status">
        {stale
          ? 'Stale · waiting for the service'
          : checked
            ? `Last checked ${contact(new Date(checked).toISOString())}`
            : 'Checking presence…'}
      </p>
      {data?.length === 0 && <p>No agent has reported yet.</p>}
      {data?.map((agent) => {
        const device = list?.find((d) => String(d.id) === agent.deviceId);
        const age = Date.now() - Date.parse(agent.updatedAt);
        const fresh = !stale && age >= -30000 && age < 90000 && device?.deviceStatus !== 'REVOKED';
        const sync = !fresh
          ? 'stale'
          : agent.sync === 'applied' && (!agent.version || agent.version !== agent.desiredVersion)
            ? 'pending'
            : agent.sync;
        return (
          <article key={agent.deviceId} className="border-t border-slate-200 pt-3 space-y-2">
            <h3 className="font-semibold">
              {device?.deviceName ?? 'Device'} · #{agent.deviceId} ·{' '}
              {device?.deviceStatus === 'REVOKED'
                ? 'Revoked'
                : fresh
                  ? 'Online'
                  : 'Stale / offline'}
            </h3>
            <p>
              Agent {agent.agentVersion} · Last contact {contact(agent.updatedAt)}
            </p>
            <p className={sync === 'applied' ? 'text-emerald-800' : 'text-amber-800'}>
              Policy {sync} · Reported {agent.version ?? '—'} · Desired{' '}
              {agent.desiredVersion ?? '—'}
            </p>
            {sync === 'failed' && <p>Check policy validation and sync on the computer.</p>}
            {!compact && (
              <>
                <p>
                  Detector {agent.detector ? 'available' : 'unavailable'} · {agent.backlog} queued{' '}
                  {agent.backlog > 0 && '· Check desktop sync if this grows.'}
                </p>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {agent.tools.map((t) => (
                    <div key={t.id} className="rounded-lg bg-slate-50 p-3">
                      <b>
                        {toolNames[t.id] ?? t.id} {t.version}
                      </b>
                      <p>
                        {!fresh && 'Last report: '}
                        {states[t.state] ?? 'Unknown'}
                      </p>
                      <p>
                        Scope: {t.scope} · Last event: {contact(t.lastEvent)}
                      </p>
                      <Link
                        to="/events"
                        state={{ workspace: activeWorkspaceId, device: agent.deviceId, tool: t.id }}
                      >
                        Recent activity
                      </Link>
                    </div>
                  ))}
                </div>
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
