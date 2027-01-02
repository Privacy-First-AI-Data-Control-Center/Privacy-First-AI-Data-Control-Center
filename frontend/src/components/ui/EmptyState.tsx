import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className = '',
}: EmptyStateProps) {
  return (
    <div
      className={`flex min-w-0 flex-col wrap-anywhere items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white/70 px-4 py-8 sm:px-6 sm:py-12 text-center ${className}`}
    >
      <div aria-hidden="true" className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500 ring-1 ring-slate-200/80">
        {icon ?? <Inbox className="h-5 w-5" />}
      </div>
      <div role="status" className="mt-4 max-w-md">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <p className="mt-1.5 text-sm leading-relaxed text-slate-600">{description}</p>
      </div>
      {action && <div className="mt-5 flex max-w-full flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}