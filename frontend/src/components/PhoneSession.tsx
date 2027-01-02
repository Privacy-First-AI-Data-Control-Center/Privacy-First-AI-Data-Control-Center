import { useEffect, useState } from 'react';
import { useLocation, NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useWorkspace } from '../context/WorkspaceContext';
import { hasPermission } from '../lib/rbac';
import { useLive, type Approval } from '../lib/live';
import type { Alert } from '../types/api';

function NoticeFeed({
  workspace,
  manage,
  onFailure,
}: {
  workspace: number;
  manage: boolean;
  onFailure: () => void;
}) {
  const approvals = useLive<Approval>(manage ? `/workspaces/${workspace}/approvals` : null);
  const alerts = useLive<Alert>(`/workspace/${workspace}/alerts`, 15000);
  const [seen, setSeen] = useState<Set<string>>();
  useEffect(() => {
    if (!alerts.data || (manage && !approvals.data)) return;
    const ids = [
      ...alerts.data.filter((a) => a.status === 'OPEN').map((a) => 'alert:' + a.id),
      ...(approvals.data ?? [])
        .filter((a) => a.status === 'pending' && Date.parse(a.expiresAt) > Date.now())
        .map((a) => 'approval:' + a.id),
    ];
    if (seen && ids.every((id) => seen.has(id))) return;
    setSeen(new Set(ids));
    if (!seen) return;
    let active = true;
    async function send() {
      try {
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration) throw new Error();
        if (active)
          await registration.showNotification('Privacy Control', {
            body: 'Open the app to review an update.',
            tag: 'privacy-update',
          });
      } catch {
        if (active) onFailure();
      }
    }
    void send();
    return () => {
      active = false;
    };
  }, [alerts.data, approvals.data, manage]);
  return alerts.stale || approvals.stale ? (
    <p role="status">Notifications delayed · reconnecting</p>
  ) : null;
}
export function PhoneSession() {
  const { pathname } = useLocation();
  const { activeWorkspace, activeRole } = useWorkspace();
  const { logout } = useAuth();
  const [enabled, setEnabled] = useState(false);
  const [failure, setFailure] = useState(false);
  const [shared, setShared] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const manage = hasPermission(activeRole, 'devices:manage');
  const available = 'Notification' in window && 'serviceWorker' in navigator;
  useEffect(() => {
    const online = () => setOffline(false),
      lost = () => setOffline(true);
    window.addEventListener('online', online);
    window.addEventListener('offline', lost);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', lost);
    };
  }, []);
  useEffect(() => {
    let last = Date.now();
    const touch = () => {
      last = Date.now();
    };
    const check = () => {
      if ((document.hidden && shared) || Date.now() - last >= 300000) void logout();
    };
    const timer = setInterval(check, 10000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pointerdown', touch);
    window.addEventListener('keydown', touch);
    window.addEventListener('scroll', touch, true);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pointerdown', touch);
      window.removeEventListener('keydown', touch);
      window.removeEventListener('scroll', touch, true);
    };
  }, [logout, shared]);
  function failed() {
    setEnabled(false);
    setFailure(true);
  }
  async function toggle() {
    if (enabled) {
      setEnabled(false);
      return;
    }
    try {
      if (
        (await Notification.requestPermission()) !== 'granted' ||
        !(await navigator.serviceWorker.getRegistration())
      ) {
        failed();
        return;
      }
      setFailure(false);
      setEnabled(true);
    } catch {
      failed();
    }
  }
  return (
    <>
      {offline && (
        <p role="alert" className="rounded-lg bg-amber-100 p-3">
          Offline · displayed data is stale. Reconnecting automatically. Changes are not queued.
        </p>
      )}
      <nav className="phone-nav lg:hidden" aria-label="Quick access">
        <span>
          {activeWorkspace?.name} · {activeRole}
        </span>
        <NavLink to="/devices">Devices</NavLink>
        <NavLink to="/events">Activity</NavLink>
        {manage && <NavLink to="/approvals">Approvals</NavLink>}
        <NavLink to="/alerts">Alerts</NavLink>
        <NavLink to="/policies">Policies</NavLink>
        <NavLink to="/settings">Settings</NavLink>
      </nav>
      {enabled && activeWorkspace && (
        <NoticeFeed
          key={activeWorkspace.id}
          workspace={activeWorkspace.id}
          manage={manage}
          onFailure={failed}
        />
      )}
      {pathname === '/settings' && (
        <section className="phone-card">
          <h2>This phone</h2>
          <p>
            Install from the browser menu using Install app or Add to Home Screen. This dashboard
            manages connected computers. It cannot inspect other Android or iOS apps or browser
            chats.
          </p>
          <p>
            Sign-in lasts in memory only. Refreshing or five minutes of inactivity requires sign-in
            again.
          </p>
          <label className="flex gap-3 items-center py-2">
            <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />
            Shared phone · sign out when hidden this session
          </label>
          <button onClick={() => void logout()}>Lock now</button>
          <p>
            Optional notifications while this app is open and visible. Only a generic reminder
            appears for new alerts or approval requests. No background push.
          </p>
          {available ? (
            <button onClick={() => void toggle()}>
              {enabled ? 'Disable' : 'Enable'} notifications
            </button>
          ) : (
            <p>Notifications unavailable in this browser.</p>
          )}
          {failure && (
            <p role="alert">Notifications are off. Check permission and the installed app.</p>
          )}
        </section>
      )}
    </>
  );
}
