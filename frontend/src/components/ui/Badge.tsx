import type { ReactNode } from 'react';
import type { Role, RuleEffect } from '../../types/api';

export type BadgeVariant =
  | 'neutral'
  | 'info'
  | 'success'
  | 'warning'
  | 'orange'
  | 'danger'
  | 'purple'
  | 'indigo';

export interface BadgeProps {
  children: ReactNode;
  variant?: BadgeVariant;
  size?: 'sm' | 'md';
  dot?: boolean;
  className?: string;
  title?: string;
}

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  neutral: 'bg-slate-100 text-slate-700 ring-slate-200/80',
  info: 'bg-sky-50 text-sky-700 ring-sky-200/80',
  success: 'bg-emerald-50 text-emerald-700 ring-emerald-200/80',
  warning: 'bg-amber-50 text-amber-800 ring-amber-200/80',
  orange: 'bg-orange-50 text-orange-800 ring-orange-200/80',
  danger: 'bg-rose-50 text-rose-700 ring-rose-200/80',
  purple: 'bg-violet-50 text-violet-700 ring-violet-200/80',
  indigo: 'bg-indigo-50 text-indigo-700 ring-indigo-200/80',
};

const DOT_CLASSES: Record<BadgeVariant, string> = {
  neutral: 'bg-slate-400',
  info: 'bg-sky-500',
  success: 'bg-emerald-500',
  warning: 'bg-amber-500',
  orange: 'bg-orange-500',
  danger: 'bg-rose-500',
  purple: 'bg-violet-500',
  indigo: 'bg-indigo-500',
};

export function Badge({
  children,
  variant = 'neutral',
  size = 'sm',
  dot = false,
  className = '',
  title,
}: BadgeProps) {
  const sizeClass =
    size === 'md'
      ? 'px-2.5 py-1 text-xs font-medium'
      : 'px-2 py-0.5 text-[11px] font-medium';

  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-full ring-1 ring-inset whitespace-nowrap tracking-wide ${sizeClass} ${VARIANT_CLASSES[variant]} ${className}`}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full ${DOT_CLASSES[variant]}`}
        />
      )}
      {children}
    </span>
  );
}

const ROLE_VARIANT: Record<Role, BadgeVariant> = {
  OWNER: 'indigo',
  ADMIN: 'info',
  MEMBER: 'success',
  VIEWER: 'neutral',
};

export function RoleBadge({
  role,
  size = 'sm',
  className = '',
}: {
  role: Role | null | undefined;
  size?: 'sm' | 'md';
  className?: string;
}) {
  if (!role) {
    return (
      <Badge variant="neutral" size={size} className={className}>
        NO ROLE
      </Badge>
    );
  }
  return (
    <Badge variant={ROLE_VARIANT[role]} size={size} dot className={className}>
      {role}
    </Badge>
  );
}

export function SeverityBadge({
  severity,
  size = 'sm',
  className = '',
}: {
  severity: string | null | undefined;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const normalized = (severity ?? 'INFO').toUpperCase();
  const variantMap: Record<string, BadgeVariant> = {
    CRITICAL: 'danger',
    HIGH: 'orange',
    MEDIUM: 'warning',
    LOW: 'info',
    INFO: 'neutral',
  };
  return (
    <Badge
      variant={variantMap[normalized] ?? 'neutral'}
      size={size}
      dot
      className={className}
    >
      {normalized}
    </Badge>
  );
}

const EFFECT_VARIANT: Record<RuleEffect, BadgeVariant> = {
  ALLOW: 'success',
  WARN: 'warning',
  REQUIRE_APPROVAL: 'orange',
  REDACT: 'purple',
  BLOCK: 'danger',
};

const EFFECT_LABEL: Record<RuleEffect, string> = {
  ALLOW: 'ALLOW',
  WARN: 'WARN',
  REQUIRE_APPROVAL: 'REQUIRE APPROVAL',
  REDACT: 'REDACT',
  BLOCK: 'BLOCK',
};

export function PolicyEffectBadge({
  effect,
  size = 'sm',
  className = '',
}: {
  effect: RuleEffect | string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const normalized = effect.toUpperCase() as RuleEffect;
  const variant = EFFECT_VARIANT[normalized] ?? 'neutral';
  const label = EFFECT_LABEL[normalized] ?? normalized;
  return (
    <Badge
      variant={variant}
      size={size}
      dot
      className={`font-mono ${className}`}
    >
      {label}
    </Badge>
  );
}

export function StatusBadge({
  status,
  size = 'sm',
  className = '',
}: {
  status: string | null | undefined;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const normalized = (status ?? 'UNKNOWN').toUpperCase();
  let variant: BadgeVariant = 'neutral';

  if (
    ['ACTIVE', 'COMPLETED', 'RESOLVED', 'SUCCESS', 'OK', 'UP', 'HEALTHY', 'CONFIRMED'].includes(
      normalized,
    )
  ) {
    variant = 'success';
  } else if (
    ['PENDING', 'INSTALLING', 'RUNNING', 'ACKNOWLEDGED', 'PENDING_VERIFICATION'].includes(
      normalized,
    )
  ) {
    variant = 'warning';
  } else if (
    ['OPEN', 'ERROR', 'FAILED', 'REVOKED', 'SUSPENDED', 'DOWN', 'CRITICAL'].includes(
      normalized,
    )
  ) {
    variant = 'danger';
  } else if (
    ['DISABLED', 'DISCONNECTED', 'ARCHIVED', 'CANCELLED', 'INACTIVE', 'DEACTIVATED'].includes(
      normalized,
    )
  ) {
    variant = 'neutral';
  }

  return (
    <Badge variant={variant} size={size} dot className={className}>
      {normalized.replace(/_/g, ' ')}
    </Badge>
  );
}
