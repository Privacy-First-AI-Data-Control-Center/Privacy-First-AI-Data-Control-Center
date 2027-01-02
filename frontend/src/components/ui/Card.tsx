import { useId, type ReactNode } from 'react';

export interface CardProps {
  children: ReactNode;
  className?: string;
}

export function Card({ children, className = '' }: CardProps) {
  return (
    <div
      className={`min-w-0 max-w-full wrap-anywhere rounded-xl border border-slate-200/90 bg-white shadow-xs ${className}`}
    >
      {children}
    </div>
  );
}

export interface CardHeaderProps {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function CardHeader({
  title,
  subtitle,
  action,
  className = '',
}: CardHeaderProps) {
  const headingId = useId();
  return (
    <div
      className={`flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-5 ${className}`}
    >
      <div className="min-w-0">
        <h2 id={headingId} className="text-base font-semibold text-slate-900">{title}</h2>
        {subtitle && (
          <p className="mt-1 text-sm leading-relaxed text-slate-600">{subtitle}</p>
        )}
      </div>
      {action && (
        <div role="group" aria-labelledby={headingId} className="flex max-w-full flex-wrap items-center gap-2">
          {action}
        </div>
      )}
    </div>
  );
}

export function CardContent({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`min-w-0 card-content ${className}`}>{children}</div>;
}

export function CardFooter({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`border-t border-slate-100 bg-slate-50/70 px-4 sm:px-5 py-3 rounded-b-xl ${className}`}
    >
      {children}
    </div>
  );
}