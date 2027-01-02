import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { useWorkspace } from '../../context/WorkspaceContext';
import {
  hasAnyPermission,
  hasMinRole,
  hasPermission,
  isReadOnlyRole,
  type Permission,
} from '../../lib/rbac';
import type { Role } from '../../types/api';

export interface RoleGateProps {
  /** Single required permission */
  permission?: Permission;
  /** Alternative: allow if role satisfies any listed permission */
  anyOf?: readonly Permission[];
  /** Alternative: allow if role meets or exceeds minimum role */
  minRole?: Role;
  /** Explicit role override (useful in tests or outside workspace context) */
  role?: Role | null;
  /** 'hide' omits children; 'disable' renders children visually disabled with tooltip */
  mode?: 'hide' | 'disable';
  /** Custom fallback rendered when hidden */
  fallback?: ReactNode;
  /** Custom tooltip shown when mode="disable" */
  disabledReason?: string;
  children: ReactNode;
}

function useSafeRole(explicitRole?: Role | null): Role | null {
  try {
    const { activeRole } = useWorkspace();
    return explicitRole !== undefined ? explicitRole : activeRole;
  } catch {
    return explicitRole ?? null;
  }
}

export function RoleGate({
  permission,
  anyOf,
  minRole,
  role,
  mode = 'hide',
  fallback = null,
  disabledReason,
  children,
}: RoleGateProps) {
  const effectiveRole = useSafeRole(role);

  let allowed = false;
  if (permission) {
    allowed = hasPermission(effectiveRole, permission);
  } else if (anyOf && anyOf.length > 0) {
    allowed = hasAnyPermission(effectiveRole, anyOf);
  } else if (minRole) {
    allowed = hasMinRole(effectiveRole, minRole);
  }

  if (allowed) {
    return <>{children}</>;
  }

  if (mode === 'disable') {
    const tooltip =
      disabledReason ??
      (isReadOnlyRole(effectiveRole)
        ? 'Read-only VIEWER role: mutations are disabled (enforced server-side).'
        : `Requires elevated workspace permissions. Current role: ${effectiveRole ?? 'NONE'} (enforced server-side).`);

    return (
      <span
        title={tooltip}
        aria-disabled="true"
        className="inline-flex cursor-not-allowed items-center"
      >
        <span className="pointer-events-none opacity-50 select-none">
          {children}
        </span>
      </span>
    );
  }

  return <>{fallback}</>;
}

export function ReadOnlyNotice({
  role,
  message = 'You have read-only VIEWER access in this workspace. Configuration and triage controls are hidden or disabled; server-side RBAC enforces all permissions.',
  className = '',
}: {
  role?: Role | null;
  message?: string;
  className?: string;
}) {
  const effectiveRole = useSafeRole(role);
  if (!isReadOnlyRole(effectiveRole)) {
    return null;
  }

  return (
    <div
      role="note"
      className={`flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-100/80 px-4 py-2.5 text-xs text-slate-700 ${className}`}
    >
      <Lock className="h-3.5 w-3.5 shrink-0 text-slate-500" />
      <span>{message}</span>
    </div>
  );
}
