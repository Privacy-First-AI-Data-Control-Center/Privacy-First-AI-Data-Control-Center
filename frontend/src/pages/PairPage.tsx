import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiClient } from '../lib/api';
import { hasPermission } from '../lib/rbac';
import { useWorkspace } from '../context/WorkspaceContext';

interface Pairing {
  deviceName: string;
  platform: string;
  phrase: string;
  expiresAt: string;
  status: string;
}
export function PairPage({ reference }: { reference: string }) {
  const { activeWorkspace, activeRole, workspaces, selectWorkspace } = useWorkspace();
  const [info, setInfo] = useState<Pairing>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!reference) return;
    let active = true;
    apiClient
      .request<Pairing>(`/pairing/${reference}`)
      .then((data) => {
        if (active) setInfo(data);
      })
      .catch(() => {
        if (active) setError(true);
      });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [reference]);
  const canManage = hasPermission(activeRole, 'devices:manage');
  async function decide(approve: boolean) {
    if (
      !info ||
      !activeWorkspace ||
      !canManage ||
      busy ||
      (approve && !confirmed) ||
      !(Date.parse(info.expiresAt) > Date.now())
    )
      return;
    setBusy(true);
    try {
      const { status } = await apiClient.request<{ status: string }>(
        `/workspaces/${activeWorkspace.id}/pairing/${reference}/decision`,
        { method: 'POST', body: { approve, phrase: info.phrase } },
      );
      setInfo({ ...info, status });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="phone-card mx-auto max-w-lg">
      <h2>Connect a computer</h2>
      {!reference || error ? (
        <p role="alert">
          Unable to confirm pairing. Check access and connection, then scan a new QR code.
        </p>
      ) : !info ? (
        <p>Checking request…</p>
      ) : info.status !== 'pending' ? (
        <p role="status">Pairing {info.status}. Check the desktop agent for connection status.</p>
      ) : !(Date.parse(info.expiresAt) > now) ? (
        <p>Pairing expired. Request a new QR code on the computer.</p>
      ) : (
        <>
          <p>
            {info.deviceName} · {info.platform}
          </p>
          <strong className="block text-2xl text-indigo-700">{info.phrase}</strong>
          <p>
            Expires at {new Date(info.expiresAt).toLocaleTimeString()}. Only connect a computer you
            recognize.
          </p>
          <label>
            Workspace
            <select
              disabled={busy}
              value={activeWorkspace?.id}
              onChange={(e) => {
                setConfirmed(false);
                selectWorkspace(Number(e.target.value));
              }}
            >
              {workspaces.map((w) => (
                <option value={w.id} key={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          {!canManage ? (
            <p>Choose a workspace where you are an owner or admin.</p>
          ) : (
            <>
              <label className="flex items-center gap-3 py-3">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                The phrase matches on my computer and I want to connect it to{' '}
                {activeWorkspace?.name}.
              </label>
              <div className="flex flex-wrap gap-3">
                <button disabled={!confirmed || busy} onClick={() => void decide(true)}>
                  Approve pairing
                </button>
                <button disabled={busy} onClick={() => void decide(false)}>
                  Deny
                </button>
              </div>
            </>
          )}
        </>
      )}
      <Link to="/devices">View devices</Link>
    </section>
  );
}
