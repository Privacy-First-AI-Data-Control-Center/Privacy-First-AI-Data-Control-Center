import type { Role } from '../types/api';

export const ROLES: readonly Role[] = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const;

export type Permission =
  | 'dashboard:view'
  | 'devices:view'
  | 'devices:manage'
  | 'integrations:view'
  | 'integrations:manage'
  | 'policies:view'
  | 'policies:manage'
  | 'policies:simulate'
  | 'events:view'
  | 'alerts:view'
  | 'alerts:triage'
  | 'alerts:manage'
  | 'audit:view'
  | 'members:view'
  | 'members:manage'
  | 'retention:manage'
  | 'exports:manage'
  | 'deletions:manage'
  | 'reports:view'
  | 'reports:manage'
  | 'settings:view'
  | 'workspace:update'
  | 'workspace:delete';

export const ROLE_RANK: Record<Role, number> = {
  OWNER: 4,
  ADMIN: 3,
  MEMBER: 2,
  VIEWER: 1,
};

const VIEWER_PERMISSIONS: readonly Permission[] = [
  'dashboard:view',
  'devices:view',
  'integrations:view',
  'policies:view',
  'events:view',
  'alerts:view',
  'reports:view',
  'members:view',
  'settings:view',
];

const MEMBER_PERMISSIONS: readonly Permission[] = [
  ...VIEWER_PERMISSIONS,
  'alerts:triage',
  'policies:simulate',
];

const ADMIN_PERMISSIONS: readonly Permission[] = [
  ...MEMBER_PERMISSIONS,
  'devices:manage',
  'integrations:manage',
  'policies:manage',
  'alerts:manage',
  'audit:view',
  'members:manage',
  'retention:manage',
  'exports:manage',
  'deletions:manage',
  'reports:manage',
  'workspace:update',
];

const OWNER_PERMISSIONS: readonly Permission[] = [
  ...ADMIN_PERMISSIONS,
  'workspace:delete',
];

const ROLE_PERMISSION_MAP: Record<Role, ReadonlySet<Permission>> = {
  OWNER: new Set(OWNER_PERMISSIONS),
  ADMIN: new Set(ADMIN_PERMISSIONS),
  MEMBER: new Set(MEMBER_PERMISSIONS),
  VIEWER: new Set(VIEWER_PERMISSIONS),
};

const ROLE_DESCRIPTIONS: Record<Role, string> = {
  OWNER: 'Full workspace ownership, member & security governance, and destructive controls.',
  ADMIN: 'Manage devices, integrations, policies, alerts, audit logs, retention, exports, and members.',
  MEMBER: 'View telemetry, triage alerts (acknowledge/resolve), and run synthetic policy simulations.',
  VIEWER: 'Strictly read-only access to dashboards, policies, events, alerts, and reports.',
};

/**
 * Type guard verifying a runtime value is one of the 4 valid RBAC roles.
 */
export function isValidRole(value: unknown): value is Role {
  return (
    value === 'OWNER' ||
    value === 'ADMIN' ||
    value === 'MEMBER' ||
    value === 'VIEWER'
  );
}

/**
 * Fail-closed permission check. Unknown, null, or undefined roles return false.
 * Note: UI permission gating improves UX only; server-side RBAC is always the source of truth.
 */
export function hasPermission(
  role: Role | null | undefined,
  permission: Permission,
): boolean {
  if (!isValidRole(role)) {
    return false;
  }
  return ROLE_PERMISSION_MAP[role].has(permission);
}

export function hasAnyPermission(
  role: Role | null | undefined,
  permissions: readonly Permission[],
): boolean {
  if (!isValidRole(role) || permissions.length === 0) {
    return false;
  }
  return permissions.some((permission) => ROLE_PERMISSION_MAP[role].has(permission));
}

export function hasAllPermissions(
  role: Role | null | undefined,
  permissions: readonly Permission[],
): boolean {
  if (!isValidRole(role) || permissions.length === 0) {
    return false;
  }
  return permissions.every((permission) => ROLE_PERMISSION_MAP[role].has(permission));
}

export function hasMinRole(
  role: Role | null | undefined,
  minRole: Role,
): boolean {
  if (!isValidRole(role)) {
    return false;
  }
  return ROLE_RANK[role] >= ROLE_RANK[minRole];
}

export function isReadOnlyRole(role: Role | null | undefined): boolean {
  return !isValidRole(role) || role === 'VIEWER';
}

export function getRoleDescription(role: Role): string {
  return ROLE_DESCRIPTIONS[role];
}

export function getPermissionsForRole(role: Role): readonly Permission[] {
  return Array.from(ROLE_PERMISSION_MAP[role]);
}
