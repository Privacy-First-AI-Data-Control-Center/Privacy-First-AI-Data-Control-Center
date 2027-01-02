import type { ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useWorkspace } from '../context/WorkspaceContext';
import { hasPermission, type Permission } from '../lib/rbac';
import { LoadingState, RoleBadge } from './ui';

export interface ProtectedRouteProps {
  children: ReactNode;
  requiredPermission?: Permission;
}

export function ProtectedRoute({
  children,
  requiredPermission,
}: ProtectedRouteProps) {
  const { isAuthenticated, isLoading } = useAuth();
  const { activeRole, activeWorkspace, isLoading: wsLoading } = useWorkspace();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <LoadingState label="Restoring secure session…" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: { pathname: location.pathname } }} />;
  }

  if (
    requiredPermission &&
    !wsLoading &&
    activeWorkspace &&
    !hasPermission(activeRole, requiredPermission)
  ) {
    return (
      <div className="mx-auto max-w-lg py-16">
        <div className="rounded-2xl border border-rose-200/80 bg-white p-8 text-center shadow-xs">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-rose-50 text-rose-600 ring-1 ring-rose-200/70">
            <ShieldOff className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-base font-semibold text-slate-900">
            Access Restricted
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">
            Your current role in{' '}
            <span className="font-semibold text-slate-900">
              {activeWorkspace.name}
            </span>{' '}
            does not permit access to this governance surface. All permissions
            are strictly enforced server-side.
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            <span className="text-xs text-slate-500">Active role:</span>
            <RoleBadge role={activeRole} size="md" />
          </div>
          <div className="mt-6">
            <Link
              to="/"
              className="inline-flex items-center rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800"
            >
              Return to Overview
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
