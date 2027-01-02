import type { ReactNode } from 'react';

export type StatCardTone = 'default' | 'indigo' | 'emerald' | 'amber' | 'rose';

export interface StatCardProps {
  label: string;
  value: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  tone?: StatCardTone;
  className?: string;
}

const TONE_ICON_STYLES: Record<StatCardTone, string> = {
  default: 'bg-slate-100 text-slate-600 ring-slate-200/70',
  indigo: 'bg-indigo-50 text-indigo-600 ring-indigo-200/70',
  emerald: 'bg-emerald-50 text-emerald-600 ring-emerald-200/70',
  amber: 'bg-amber-50 text-amber-600 ring-amber-200/70',
  rose: 'bg-rose-50 text-rose-600 ring-rose-200/70',
};

export function StatCard({
  label,
  value,
  subtitle,
  icon,
  tone = 'default',
  className = '',
}: StatCardProps) {
  return (
    <div
      className={`rounded-xl border border-slate-200/90 bg-white p-5 shadow-xs transition-colors hover:border-slate-300/90 ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
            {label}
          </p>
          <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
            {value}
          </div>
          {subtitle && (
            <p className="mt-1.5 text-xs text-slate-500">{subtitle}</p>
          )}
        </div>
        {icon && (
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset ${TONE_ICON_STYLES[tone]}`}
          >
            {icon}
          </div>
        )}
      </div>
    </div>
  );
}
