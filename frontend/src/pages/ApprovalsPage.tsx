import { useEffect, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { hasPermission } from '../lib/rbac';
import { apiClient } from '../lib/api';
import { useLive, type Approval } from '../lib/live';
import { toolNames } from '../lib/tools';

export function ApprovalsPage() {
  const { activeWorkspace, activeRole } = useWorkspace();
  if (!activeWorkspace || !hasPermission(activeRole, 'devices:manage'))
    return <p>Approval decisions require an owner or administrator.</p>;
  return <Inbox key={`${activeWorkspace.id}:${activeRole}`} workspaceId={activeWorkspace.id} name={activeWorkspace.name} />;
}

function Inbox({ workspaceId, name }: { workspaceId: number; name: string }) {
  const path = `/workspaces/${workspaceId}/approvals`;
  const { data, stale, refresh, checked, refreshing } = useLive<Approval>(path, 5000);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [decisions, setDecisions] = useState<Record<string, string>>({});
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  async function decide(row: Approval, approve: boolean) {
    if (
      busy ||
      refreshing ||
      stale ||
      !navigator.onLine ||
      row.status !== 'pending' ||
      !(Date.parse(row.expiresAt) > Date.now())
    )
      return;
    setBusy(true);
    try {
      const result = await apiClient.request<{ status: string }>(
        `${path}/${encodeURIComponent(row.id)}/decision`,
        { method: 'POST', body: { approve } },
      );
      if (result.status !== (approve ? 'approved' : 'denied')) throw new Error();
      setDecisions((prev) => ({ ...prev, [row.id]: result.status }));
    } catch {
      setDecisions((prev) => ({
        ...prev,
        [row.id]: 'unconfirmed',
      }));
    } finally {
      setBusy(false);
      refresh();
    }
  }
  return (
    <div className="space-y-3">
      <section className="phone-card">
        <h2>Approval inbox · {name}</h2>
        <p>
          Compare the device, action and time with the prompt on your computer. Deny if unsure.
          Approval applies once to that action only. Expiry denies access. Nothing is executed
          remotely.
        </p>
        <p role="status">
          {stale
            ? 'Stale · reconnecting. Decisions paused.'
            : checked
              ? `Checked ${new Date(checked).toLocaleTimeString()}`
              : 'Loading…'}
        </p>
        <button onClick={refresh}>Refresh inbox</button>
      </section>
      {data?.length === 0 && <p>No requests in this workspace.</p>}
      {data?.map((row) => {
        const pending = row.status === 'pending' && Date.parse(row.expiresAt) > now;
        const decision = decisions[row.id];
        return (
          <article className="phone-card" key={row.id}>
            <h2>
              {toolNames[row.tool] ?? row.tool} · {row.action}
            </h2>
            <p>
              Device #{row.deviceId} · Policy {row.version}
            </p>
            <p>
              Requested {new Date(row.createdAt).toLocaleString()} · Request {row.id}
            </p>
            <strong>
              {pending
                ? `Expires in ${Math.ceil((Date.parse(row.expiresAt) - now) / 1000)}s`
                : row.status === 'pending'
                  ? 'Expired'
                  : row.status}
            </strong>
            {decision === 'unconfirmed' ? (
              <p role="alert">Not confirmed. {pending && !refreshing && !stale
                ? 'Still pending. Review the request before retrying.'
                : 'Check the latest inbox status.'}</p>
            ) : decision && <p role="status">Decision: {decision}</p>}
            {pending && !refreshing && (!decision || decision === 'unconfirmed') && (
              <div className="flex flex-wrap gap-4">
                <button disabled={busy || stale} onClick={() => void decide(row, true)}>
                  Approve once
                </button>
                <button disabled={busy || stale} onClick={() => void decide(row, false)}>
                  Deny
                </button>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
