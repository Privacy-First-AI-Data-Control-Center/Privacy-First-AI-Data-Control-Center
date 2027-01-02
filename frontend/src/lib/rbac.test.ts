import { describe, expect, it } from 'vitest';
import {
  ROLES,
  getPermissionsForRole,
  getRoleDescription,
  hasAllPermissions,
  hasAnyPermission,
  hasMinRole,
  hasPermission,
  isReadOnlyRole,
  isValidRole,
  type Permission,
} from './rbac';
import type { Role } from '../types/api';

const ALL_PERMISSIONS: readonly Permission[] = [
  'dashboard:view',
  'devices:view',
  'devices:manage',
  'integrations:view',
  'integrations:manage',
  'policies:view',
  'policies:manage',
  'policies:simulate',
  'events:view',
  'alerts:view',
  'alerts:triage',
  'alerts:manage',
  'audit:view',
  'members:view',
  'members:manage',
  'retention:manage',
  'exports:manage',
  'deletions:manage',
  'reports:view',
  'reports:manage',
  'settings:view',
  'workspace:update',
  'workspace:delete',
];

const EXPECTED_MATRIX: Record<Role, readonly Permission[]> = {
  OWNER: ALL_PERMISSIONS,
  ADMIN: ALL_PERMISSIONS.filter((p) => p !== 'workspace:delete'),
  MEMBER: [
    'dashboard:view',
    'devices:view',
    'integrations:view',
    'policies:view',
    'policies:simulate',
    'events:view',
    'alerts:view',
    'alerts:triage',
    'members:view',
    'reports:view',
    'settings:view',
  ],
  VIEWER: [
    'dashboard:view',
    'devices:view',
    'integrations:view',
    'policies:view',
    'events:view',
    'alerts:view',
    'members:view',
    'reports:view',
    'settings:view',
  ],
};

describe('RBAC permission matrix', () => {
  it.each(ROLES)('enforces exact permission matrix for %s', (role) => {
    const allowedSet = new Set(EXPECTED_MATRIX[role]);
    for (const permission of ALL_PERMISSIONS) {
      expect(
        hasPermission(role, permission),
        `Expected ${role} -> ${permission} to be ${allowedSet.has(permission)}`,
      ).toBe(allowedSet.has(permission));
    }
    expect(new Set(getPermissionsForRole(role))).toEqual(allowedSet);
  });

  it('allows OWNER full workspace control including workspace deletion', () => {
    expect(hasPermission('OWNER', 'workspace:delete')).toBe(true);
    expect(hasPermission('OWNER', 'members:manage')).toBe(true);
    expect(hasPermission('OWNER', 'audit:view')).toBe(true);
    expect(hasPermission('OWNER', 'retention:manage')).toBe(true);
    expect(hasPermission('OWNER', 'exports:manage')).toBe(true);
    expect(hasPermission('OWNER', 'deletions:manage')).toBe(true);
  });

  it('grants ADMIN governance management while denying workspace deletion', () => {
    expect(hasPermission('ADMIN', 'workspace:delete')).toBe(false);
    expect(hasPermission('ADMIN', 'workspace:update')).toBe(true);
    expect(hasPermission('ADMIN', 'members:manage')).toBe(true);
    expect(hasPermission('ADMIN', 'devices:manage')).toBe(true);
    expect(hasPermission('ADMIN', 'integrations:manage')).toBe(true);
    expect(hasPermission('ADMIN', 'policies:manage')).toBe(true);
    expect(hasPermission('ADMIN', 'alerts:manage')).toBe(true);
    expect(hasPermission('ADMIN', 'audit:view')).toBe(true);
    expect(hasPermission('ADMIN', 'retention:manage')).toBe(true);
    expect(hasPermission('ADMIN', 'exports:manage')).toBe(true);
    expect(hasPermission('ADMIN', 'deletions:manage')).toBe(true);
  });

  it('allows MEMBER triage and policy simulation while blocking admin mutations and audit logs', () => {
    expect(hasPermission('MEMBER', 'alerts:triage')).toBe(true);
    expect(hasPermission('MEMBER', 'policies:simulate')).toBe(true);
    expect(hasPermission('MEMBER', 'dashboard:view')).toBe(true);

    expect(hasPermission('MEMBER', 'members:manage')).toBe(false);
    expect(hasPermission('MEMBER', 'devices:manage')).toBe(false);
    expect(hasPermission('MEMBER', 'integrations:manage')).toBe(false);
    expect(hasPermission('MEMBER', 'policies:manage')).toBe(false);
    expect(hasPermission('MEMBER', 'alerts:manage')).toBe(false);
    expect(hasPermission('MEMBER', 'audit:view')).toBe(false);
    expect(hasPermission('MEMBER', 'retention:manage')).toBe(false);
    expect(hasPermission('MEMBER', 'exports:manage')).toBe(false);
    expect(hasPermission('MEMBER', 'deletions:manage')).toBe(false);
    expect(hasPermission('MEMBER', 'workspace:delete')).toBe(false);
  });

  it('keeps VIEWER strictly read-only with zero mutation or audit permissions', () => {
    expect(hasPermission('VIEWER', 'dashboard:view')).toBe(true);
    expect(hasPermission('VIEWER', 'devices:view')).toBe(true);
    expect(hasPermission('VIEWER', 'integrations:view')).toBe(true);
    expect(hasPermission('VIEWER', 'policies:view')).toBe(true);
    expect(hasPermission('VIEWER', 'events:view')).toBe(true);
    expect(hasPermission('VIEWER', 'alerts:view')).toBe(true);
    expect(hasPermission('VIEWER', 'reports:view')).toBe(true);

    expect(hasPermission('VIEWER', 'alerts:triage')).toBe(false);
    expect(hasPermission('VIEWER', 'policies:simulate')).toBe(false);
    expect(hasPermission('VIEWER', 'devices:manage')).toBe(false);
    expect(hasPermission('VIEWER', 'integrations:manage')).toBe(false);
    expect(hasPermission('VIEWER', 'policies:manage')).toBe(false);
    expect(hasPermission('VIEWER', 'alerts:manage')).toBe(false);
    expect(hasPermission('VIEWER', 'audit:view')).toBe(false);
    expect(hasPermission('VIEWER', 'members:manage')).toBe(false);
    expect(hasPermission('VIEWER', 'retention:manage')).toBe(false);
    expect(hasPermission('VIEWER', 'exports:manage')).toBe(false);
    expect(hasPermission('VIEWER', 'deletions:manage')).toBe(false);
    expect(hasPermission('VIEWER', 'workspace:update')).toBe(false);
    expect(hasPermission('VIEWER', 'workspace:delete')).toBe(false);
  });

  it('fails closed for null, undefined, and unknown roles', () => {
    const invalidRoles = [null, undefined, '' as Role, 'SUPERADMIN' as Role];
    for (const invalid of invalidRoles) {
      expect(isValidRole(invalid)).toBe(false);
      expect(isReadOnlyRole(invalid)).toBe(true);
      expect(hasMinRole(invalid, 'VIEWER')).toBe(false);
      for (const permission of ALL_PERMISSIONS) {
        expect(hasPermission(invalid, permission)).toBe(false);
      }
    }
  });

  it('evaluates compound helpers (hasAnyPermission, hasAllPermissions, hasMinRole, isReadOnlyRole)', () => {
    expect(hasAnyPermission('MEMBER', ['policies:manage', 'policies:simulate'])).toBe(true);
    expect(hasAnyPermission('VIEWER', ['policies:manage', 'policies:simulate'])).toBe(false);
    expect(hasAnyPermission('OWNER', [])).toBe(false);

    expect(hasAllPermissions('ADMIN', ['policies:manage', 'audit:view'])).toBe(true);
    expect(hasAllPermissions('ADMIN', ['policies:manage', 'workspace:delete'])).toBe(false);
    expect(hasAllPermissions('OWNER', [])).toBe(false);

    expect(hasMinRole('OWNER', 'OWNER')).toBe(true);
    expect(hasMinRole('ADMIN', 'OWNER')).toBe(false);
    expect(hasMinRole('ADMIN', 'ADMIN')).toBe(true);
    expect(hasMinRole('MEMBER', 'ADMIN')).toBe(false);
    expect(hasMinRole('MEMBER', 'MEMBER')).toBe(true);
    expect(hasMinRole('VIEWER', 'MEMBER')).toBe(false);
    expect(hasMinRole('VIEWER', 'VIEWER')).toBe(true);

    expect(isReadOnlyRole('VIEWER')).toBe(true);
    expect(isReadOnlyRole('MEMBER')).toBe(false);
    expect(isReadOnlyRole('ADMIN')).toBe(false);
    expect(isReadOnlyRole('OWNER')).toBe(false);

    for (const role of ROLES) {
      expect(getRoleDescription(role).length).toBeGreaterThan(10);
    }
  });
});
