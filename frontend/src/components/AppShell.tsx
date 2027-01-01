import {PhoneSession} from './PhoneSession';
import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Activity,
  Bell,
  Blocks,
  Building2,
  ChevronDown,
  FlaskConical,
  Laptop,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Plus,
  ScrollText,
  Settings,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient } from '../lib/api';
import { formatUptime, getInitials } from '../lib/format';
import { hasPermission, isReadOnlyRole, type Permission } from '../lib/rbac';
import type { HealthStatus } from '../types/api';
import { CreateWorkspaceModal } from './CreateWorkspaceModal';
import {
  Badge,
  ErrorBanner,
  LoadingState,
  RoleBadge,
} from './ui';

interface NavItem {
  label: string;
  to: string;
  icon: typeof LayoutDashboard;
  permission?: Permission;
  end?: boolean;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: 'Monitor',
    items: [
      { label: 'Overview', to: '/', icon: LayoutDashboard, end: true },
      { label: 'Events & Telemetry', to: '/events', icon: Activity },
      { label: 'Approvals', to: '/approvals', icon: ShieldCheck, permission:'devices:manage' },
      { label: 'Alerts & Triage', to: '/alerts', icon: Bell },
    ],
  },
  {
    title: 'Guardrails & Assets',
    items: [
      { label: 'Policies & Rules', to: '/policies', icon: ShieldAlert },
      { label: 'Policy Simulator', to: '/simulator', icon: FlaskConical },
      { label: 'Devices & Agents', to: '/devices', icon: Laptop },
      { label: 'AI Integrations', to: '/integrations', icon: Blocks },
    ],
  },
  {
    title: 'Governance',
    items: [
      {
        label: 'Audit Logs',
        to: '/audit-logs',
        icon: ScrollText,
        permission: 'audit:view',
      },
      { label: 'Settings & Privacy', to: '/settings', icon: Settings },
    ],
  },
];

const ROUTE_TITLES: Record<string, { title: string; subtitle: string }> = {
  '/': {
    title: 'Security Overview',
    subtitle: 'Real-time privacy posture, telemetry trends, and active policy enforcement.',
  },
  '/events': {
    title: 'Events & Telemetry',
    subtitle: 'Metadata-only AI tool activity stream with strict zero-secret retention.',
  },
  '/approvals': { title:'Approvals',subtitle:'Review time-limited action requests.' },
  '/pair': { title:'Confirm pairing',subtitle:'Check the phrase and workspace before connecting.' },
  '/alerts': {
    title: 'Alerts & Triage',
    subtitle: 'Investigate policy violations, risk escalations, and incident timelines.',
  },
  '/policies': {
    title: 'Policies & Rules',
    subtitle: 'Immutable versioned privacy guardrails compiled for local agent enforcement.',
  },
  '/simulator': {
    title: 'Policy Simulator',
    subtitle: 'Dry-run synthetic scenarios against active policies before production rollout.',
  },
  '/devices': {
    title: 'Devices & Agents',
    subtitle: 'Manage enrolled workstations, one-time pairing codes, and agent credentials.',
  },
  '/integrations': {
    title: 'AI Integrations',
    subtitle: 'Connect and inspect supported AI tool connectors and enforcement capabilities.',
  },
  '/audit-logs': {
    title: 'Audit Logs',
    subtitle: 'Tamper-evident administrative activity log restricted to OWNER and ADMIN roles.',
  },
  '/settings': {
    title: 'Settings & Privacy',
    subtitle: 'Workspace members, retention policies, data exports, deletion requests, and profile.',
  },
};

export function AppShell() {
  const { user, logout } = useAuth();
  const {
    workspaces,
    activeWorkspace,
    activeRole,
    isLoading: wsLoading,
    error: wsError,
    selectWorkspace,
    refreshWorkspaces,
  } = useWorkspace();
  const location = useLocation();


  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [health, setHealth] = useState<'healthy' | 'degraded' | 'offline'>('offline');
  const [healthDetails, setHealthDetails] = useState<HealthStatus | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  // Poll backend /health quietly for the sidebar status dot
  useEffect(() => {
    let active = true;
    const poll = async () => {
      const controller = new AbortController();
      try {
        const res = await apiClient.health.check(controller.signal);
        if (!active) return;
        setHealthDetails(res);
        if (res.status === 'ok' && res.database !== 'down') {
          setHealth('healthy');
        } else {
          setHealth('degraded');
        }
      } catch {
        if (!active) return;
        setHealth('offline');
        setHealthDetails(null);
      }
    };

    void poll();
    const timer = window.setInterval(() => {
      void poll();
    }, 30_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Close mobile drawer on route navigation
  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  const routeMeta = useMemo(() => {
    return (
      ROUTE_TITLES[location.pathname] ?? {
        title: 'Control Center',
        subtitle: 'Privacy-First AI Data Control Center',
      }
    );
  }, [location.pathname]);

  const handleLogout = async () => {
    setSigningOut(true);
    try {
      await logout();
      // ProtectedRoute redirects immediately once local sign-in is cleared.
    } finally {
      setSigningOut(false);
    }
  };

  const healthDotColor =
    health === 'healthy'
      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]'
      : health === 'degraded'
        ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.65)]'
        : 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.65)]';

  const healthLabel =
    health === 'healthy'
      ? 'API Healthy'
      : health === 'degraded'
        ? 'API Degraded'
        : 'API Offline';

  const healthTooltip = healthDetails
    ? `Status: ${healthDetails.status} | DB: ${healthDetails.database ?? 'unknown'} | Uptime: ${formatUptime(healthDetails.uptime)}`
    : 'Backend health endpoint unreachable';

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[#0b1120] text-slate-200">
      {/* Brand Header */}
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-slate-800/80 px-5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400 ring-1 ring-indigo-400/30">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="leading-tight">
            <p className="text-sm font-semibold tracking-tight text-white">
              Privacy Control
            </p>
            <p className="text-[10px] font-medium uppercase tracking-widest text-slate-400">
              AI Data Center
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation"
          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Workspace Switcher */}
      <div className="border-b border-slate-800/80 p-4">
        <div className="flex items-center justify-between">
          <label
            htmlFor="workspace-switcher"
            className="text-[10px] font-semibold uppercase tracking-widest text-slate-400"
          >
            Active Workspace
          </label>
          <button
            type="button"
            onClick={() => setCreateModalOpen(true)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-indigo-300 transition-colors hover:bg-indigo-500/15 hover:text-indigo-200"
          >
            <Plus className="h-3 w-3" />
            New
          </button>
        </div>

        <div className="relative mt-2">
          <select
            id="workspace-switcher"
            aria-label="Switch active workspace"
            disabled={wsLoading || workspaces.length === 0}
            value={activeWorkspace?.id ?? ''}
            onChange={(e) => {
              const id = Number(e.target.value);
              if (Number.isInteger(id) && id > 0) {
                selectWorkspace(id);
              }
            }}
            className="w-full appearance-none rounded-lg border border-slate-700/90 bg-slate-900/90 py-2 pl-3 pr-8 text-xs font-medium text-white transition-colors hover:border-slate-600 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {workspaces.length === 0 ? (
              <option value="">
                {wsLoading ? 'Loading workspaces…' : 'No workspace yet'}
              </option>
            ) : (
              workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.workspaceType})
                </option>
              ))
            )}
          </select>
          <ChevronDown
            aria-hidden="true"
            className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
          />
        </div>

        {activeWorkspace && (
          <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px]">
            <span className="truncate font-mono text-slate-400">
              WS #{activeWorkspace.id}
            </span>
            <RoleBadge role={activeRole} />
          </div>
        )}
      </div>

      {/* Navigation Links */}
      <nav
        aria-label="Primary governance navigation"
        className="flex-1 space-y-5 overflow-y-auto px-3 py-4"
      >
        {NAV_GROUPS.map((group) => {
          const visibleItems = group.items.filter(
            (item) => !item.permission || hasPermission(activeRole, item.permission),
          );
          if (visibleItems.length === 0) return null;

          return (
            <div key={group.title}>
              <p className="px-3 text-[10px] font-semibold uppercase tracking-widest text-slate-500">
                {group.title}
              </p>
              <ul className="mt-1.5 space-y-0.5">
                {visibleItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.end}
                        className={({ isActive }) =>
                          `group flex items-center gap-3 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                            isActive
                              ? 'bg-indigo-600/20 text-white ring-1 ring-inset ring-indigo-500/35'
                              : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
                          }`
                        }
                      >
                        {({ isActive }) => (
                          <>
                            <Icon
                              className={`h-4 w-4 shrink-0 ${
                                isActive
                                  ? 'text-indigo-400'
                                  : 'text-slate-500 group-hover:text-slate-300'
                              }`}
                            />
                            <span className="truncate">{item.label}</span>
                          </>
                        )}
                      </NavLink>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      {/* Health Indicator + User Footer */}
      <div className="shrink-0 space-y-3 border-t border-slate-800/80 p-4">
        <div
          title={healthTooltip}
          className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-[11px]"
        >
          <span className="flex items-center gap-2 font-medium text-slate-300">
            <span className={`h-2 w-2 rounded-full ${healthDotColor}`} />
            {healthLabel}
          </span>
          <span className="font-mono text-[10px] text-slate-500">
            {healthDetails?.database === 'up' ? 'DB UP' : health === 'offline' ? 'OFFLINE' : 'CHECK'}
          </span>
        </div>

        <div className="flex items-center gap-3 rounded-lg bg-slate-900/50 px-2.5 py-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-500/20 text-xs font-semibold text-indigo-300 ring-1 ring-indigo-400/30">
            {getInitials(user?.displayName || user?.username)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-white">
              {user?.displayName || user?.username || 'Operator'}
            </p>
            <p className="truncate text-[11px] text-slate-400">
              @{user?.username || 'user'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            disabled={signingOut}
            title="Sign out"
            aria-label="Sign out"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-rose-400 disabled:opacity-50"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-800/80 lg:fixed lg:inset-y-0 lg:flex lg:flex-col">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px]"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center justify-between gap-4 border-b border-slate-200/90 bg-white/90 px-4 backdrop-blur-md sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold tracking-tight text-slate-900">
                {routeMeta.title}
              </h1>
              <p className="hidden truncate text-xs text-slate-500 sm:block">
                {routeMeta.subtitle}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            {activeWorkspace && (
              <div className="hidden items-center gap-2 md:flex">
                <Badge variant="neutral" size="md">
                  {activeWorkspace.name}
                </Badge>
                <RoleBadge role={activeRole} size="md" />
                {isReadOnlyRole(activeRole) && (
                  <Badge
                    variant="warning"
                    size="md"
                    title="VIEWER accounts cannot mutate workspace resources"
                  >
                    <Lock className="h-3 w-3" />
                    Read-Only
                  </Badge>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs transition-colors hover:border-slate-300 hover:bg-slate-50"
            >
              <Plus className="h-3.5 w-3.5 text-indigo-600" />
              <span className="sr-only sm:not-sr-only">New Workspace</span>
            </button>
          </div>
        </header>

        {/* Workspace Canvas */}
        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-7xl space-y-6">
            {wsError && (
              <ErrorBanner
                title="Unable to load workspaces"
                message={wsError}
                onRetry={() => void refreshWorkspaces()}
              />
            )}

            {wsLoading && workspaces.length === 0 ? (
              <LoadingState label="Loading your governance workspaces…" />
            ) : workspaces.length === 0 && !wsError ? (
              <div className="mx-auto max-w-xl py-12">
                <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xs">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200/70">
                    <Building2 className="h-7 w-7" />
                  </div>
                  <h2 className="mt-5 text-lg font-semibold text-slate-900">
                    Create your first governance workspace
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">
                    Workspaces isolate enrolled endpoints, AI tool integrations,
                    versioned privacy policies, and audit trails. Start by
                    creating a personal or team workspace.
                  </p>
                  <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => setCreateModalOpen(true)}
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500"
                    >
                      <Plus className="h-4 w-4" />
                      Create First Workspace
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <><PhoneSession/><Outlet key={activeWorkspace?.id} /></>
            )}
          </div>
        </main>
      </div>

      <CreateWorkspaceModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
      />
    </div>
  );
}
