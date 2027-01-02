import { Loader2 } from 'lucide-react';

export interface LoadingStateProps {
  label?: string;
  compact?: boolean;
  className?: string;
}

export function LoadingState({
  label = 'Loading governance data…',
  compact = false,
  className = '',
}: LoadingStateProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex min-w-0 flex-col items-center justify-center text-center wrap-anywhere ${
        compact ? 'py-8' : 'py-16'
      } ${className}`}
    >
      <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 ring-1 ring-indigo-100">
        <Loader2 className="h-5 w-5 motion-safe:animate-spin" />
      </div>
      <p className="mt-3 text-sm font-medium text-slate-600">{label}</p>
    </div>
  );
}

export function StatGridSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div role="status" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <span className="sr-only">Loading statistics…</span>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="motion-safe:animate-pulse rounded-xl border border-slate-200 bg-white p-5"
        >
          <div className="h-3 w-24 rounded bg-slate-200" />
          <div className="mt-3 h-7 w-16 rounded bg-slate-200" />
          <div className="mt-3 h-3 w-32 rounded bg-slate-100" />
        </div>
      ))}
    </div>
  );
}

export function TableSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div role="status" className="motion-safe:animate-pulse divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
      <span className="sr-only">Loading table…</span>
      <div className="flex items-center justify-between px-5 py-3.5 bg-slate-50/70">
        <div className="h-3 w-28 rounded bg-slate-200" />
        <div className="h-3 w-20 rounded bg-slate-200" />
      </div>
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="flex items-center justify-between gap-4 px-5 py-4">
          <div className="h-3.5 w-1/3 rounded bg-slate-200" />
          <div className="h-3.5 w-1/4 rounded bg-slate-100" />
          <div className="h-5 w-16 rounded-full bg-slate-100" />
        </div>
      ))}
    </div>
  );
}