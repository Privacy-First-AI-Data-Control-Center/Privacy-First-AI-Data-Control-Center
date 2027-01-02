import type { ComponentPropsWithoutRef } from 'react';
import { Eye, EyeOff } from 'lucide-react';

type FormFieldProps = ComponentPropsWithoutRef<'input'> & {
  id: string;
  name: string;
  label: string;
  error?: string;
  onTogglePassword?: () => void;
};

export function FormField({ id, label, error, onTogglePassword, ...input }: FormFieldProps) {
  const visible = input.type === 'text';
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-semibold uppercase tracking-wider text-slate-600">
        {label}
      </label>
      <div className="relative mt-1.5">
        <input
          {...input}
          id={id}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          className={`block w-full rounded-lg border bg-white py-2.5 pl-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 disabled:opacity-60 ${
            onTogglePassword ? 'pr-12' : 'pr-3.5'
          } ${error ? 'border-red-600 focus:ring-red-500/30' : 'border-slate-300 focus:border-indigo-500 focus:ring-indigo-500/30'}`}
        />
        {onTogglePassword && (
          <button
            type="button"
            disabled={input.disabled}
            onClick={onTogglePassword}
            aria-label={visible ? 'Hide password' : 'Show password'}
            aria-controls={id}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-2 text-slate-500 hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        )}
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
