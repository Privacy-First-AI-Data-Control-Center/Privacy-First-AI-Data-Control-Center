import { AlertCircle, RefreshCw, X } from 'lucide-react';

export interface ErrorBannerProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  className?: string;
}

export function ErrorBanner({
  title = 'Action could not be completed',
  message,
  onRetry,
  onDismiss,
  className = '',
}: ErrorBannerProps) {
  return (
    <div
      className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2 wrap-anywhere sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-3 rounded-xl border border-rose-200 bg-rose-50/90 px-4 py-3.5 text-rose-900 ${className}`}
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
      <div role="alert">
        <p className="text-sm font-semibold text-rose-900">{title}</p>
        <p className="mt-0.5 text-sm leading-relaxed text-rose-700 break-words">
          {message}
        </p>
      </div>
      {(onRetry || onDismiss) && (
        <div className="col-start-2 flex flex-wrap items-center sm:col-start-3 gap-1.5">
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-sm font-medium text-rose-700 transition-colors hover:bg-rose-50"
            >
              <RefreshCw className="h-3 w-3" />
              Retry
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss error"
              className="inline-flex items-center justify-center rounded-lg p-2 text-rose-700 transition-colors hover:bg-rose-100 hover:text-rose-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}