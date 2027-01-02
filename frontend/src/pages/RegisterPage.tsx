import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  Loader2,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { FormField } from '../components/ui/FormField';
import { registerSchema, useFormValidation } from '../lib/forms';
import { getApiErrorMessage } from '../lib/api';
import { ErrorBanner } from '../components/ui';

export function RegisterPage() {
  const { isAuthenticated, isLoading, register } = useAuth();
  const navigate = useNavigate();

  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { errors, validate } = useFormValidation(registerSchema, {
    displayName, username, email, password, confirmPassword,
  });

  if (!isLoading && isAuthenticated) {
    return <Navigate to="/" replace />;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const data = validate(event.currentTarget);
    if (!data) return;

    setSubmitting(true);
    try {
      await register({
        displayName: data.displayName,
        username: data.username,
        email: data.email,
        passwordHash: data.password,
      });

      navigate('/login', {
        replace: true,
        state: {
          registeredUserId: data.email,
          notice: 'Account created successfully. Sign in to set up your first workspace.',
        },
      });
    } catch (err) {
      setError(
        getApiErrorMessage(err, 'Registration failed. Please check your details.'),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid min-h-screen grid-cols-1 bg-slate-50 lg:grid-cols-12">
      {/* Left Brand Panel */}
      <div className="relative hidden flex-col justify-between overflow-hidden bg-[#0b1120] p-10 text-slate-200 lg:col-span-5 lg:flex xl:p-12">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(99,102,241,0.2),transparent_55%),radial-gradient(circle_at_bottom_right,rgba(14,165,233,0.12),transparent_50%)]"
        />

        <div className="relative flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400 ring-1 ring-indigo-400/30">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div>
            <p className="text-sm font-semibold tracking-tight text-white">
              Privacy-First AI Data Control Center
            </p>
            <p className="text-[11px] uppercase tracking-widest text-slate-400">
              Operator Onboarding
            </p>
          </div>
        </div>

        <div className="relative space-y-4">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/15 px-3 py-1 text-[11px] font-medium text-indigo-300 ring-1 ring-indigo-400/25">
            <UserPlus className="h-3.5 w-3.5" />
            Least-privilege account provisioning
          </span>
          <h2 className="text-2xl font-semibold tracking-tight text-white xl:text-3xl">
            Start governing workstation AI activity in minutes.
          </h2>
          <p className="text-sm leading-relaxed text-slate-400">
            Register your operator account, create an isolated personal or team
            workspace, and pair your local privacy agent using short-lived
            one-time enrollment codes.
          </p>
        </div>

        <p className="relative text-xs text-slate-500">
          Passwords are salted and hashed server-side &middot; Session tokens
          stay scoped to your browser tab
        </p>
      </div>

      {/* Right Registration Card */}
      <div className="flex flex-col items-center justify-center px-4 py-12 sm:px-8 lg:col-span-7">
        <div className="w-full max-w-md space-y-6">
          <div className="flex items-center gap-3 lg:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-indigo-400">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">
                Privacy Control Center
              </p>
              <p className="text-xs text-slate-500">Operator Onboarding</p>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200/90 bg-white p-7 shadow-sm sm:p-8">
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">
                Create an operator account
              </h1>
              <p className="mt-1.5 text-xs text-slate-500">
                Set up your credentials to create or join a privacy governance
                workspace.
              </p>
            </div>

            {error && (
              <ErrorBanner
                title="Registration failed"
                message={error}
                onDismiss={() => setError(null)}
                className="mt-5"
              />
            )}

            <form aria-busy={submitting} onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
              <FormField
                label="Display Name"
                id="register-display-name"
                name="displayName"
                type="text"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Alex Rivera"
                required
                minLength={3}
                error={errors.displayName}
                disabled={submitting}
              />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FormField
                  label="Username"
                  id="register-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="arivera"
                  required
                  minLength={3}
                  error={errors.username}
                  disabled={submitting}
                />
                <FormField
                  label="Work Email"
                  id="register-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alex@example.test"
                  required
                  error={errors.email}
                  disabled={submitting}
                />
              </div>
              <FormField
                label="Password"
                id="register-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimum 6 characters"
                required
                minLength={6}
                onTogglePassword={() => setShowPassword(prev => !prev)}
                error={errors.password}
                disabled={submitting}
              />
              <FormField
                label="Confirm Password"
                id="register-confirm-password"
                name="confirmPassword"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your password"
                required
                minLength={6}
                error={errors.confirmPassword}
                disabled={submitting}
              />

              <button
                type="submit"
                disabled={submitting}
                className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {submitting ? 'Creating Account…' : 'Create Account'}
              </button>
            </form>

            <div className="mt-6 border-t border-slate-100 pt-5 text-center text-xs text-slate-500">
              Already have an account?{' '}
              <Link
                to="/login"
                className="font-semibold text-indigo-600 hover:text-indigo-500"
              >
                Sign in
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}