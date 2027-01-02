import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  CheckCircle2,
  Loader2,
  Lock,
  ShieldCheck,
  ShieldHalf,
  TerminalSquare,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { FormField } from '../components/ui/FormField';
import { loginSchema, resetSchema, useFormValidation } from '../lib/forms';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { Modal } from '../components/ui/Modal';
import { ErrorBanner } from '../components/ui';

interface LoginLocationState {
  from?: { pathname?: string };
  registeredUserId?: string;
  notice?: string;
}

function ResetPassword({ close }: { close: (done: boolean) => void }) {
  const [values, setValues] = useState({ token: '', newPassword: '', confirmPassword: '' });
  const { errors, validate } = useFormValidation(resetSchema, values);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setFailed(false);
    const data = validate(event.currentTarget);
    if (!data) return;
    setBusy(true);
    try {
      const reply = await apiClient.auth.resetPassword({ token: data.token, newPassword: data.newPassword });
      if (reply?.success !== true) throw new Error();
      close(true);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return <Modal open title="Choose a new password" onClose={() => { if (!busy) close(false); }}>
    <form noValidate onSubmit={submit} className="space-y-4 text-sm text-slate-700">
      <p>Use an existing reset token and at least six characters for your password. This page cannot issue tokens.</p>
      {failed && <p role="alert">Reset not confirmed. Check your connection and make sure the token is valid and unused.</p>}
      {([['token', 'Reset token'], ['newPassword', 'New password'], ['confirmPassword', 'Confirm new password']] as const).map(([name, label]) => (
        <FormField key={name} id={`reset-${name}`} name={name} label={label} type="password" required
          autoComplete={name === 'token' ? 'off' : 'new-password'} disabled={busy} error={errors[name]}
          value={values[name]} onChange={e => setValues({ ...values, [name]: e.target.value })} />
      ))}
      <button disabled={busy} className="w-full rounded-lg bg-indigo-700 py-3 font-semibold text-white disabled:opacity-60">
        {busy ? 'Resetting…' : 'Reset password'}
      </button>
    </form>
  </Modal>;
}

export function LoginPage({pairing=false}:{pairing?:boolean}={}) {
  const [reset, setReset] = useState<'idle' | 'open' | 'done'>('idle');
  const { isAuthenticated, isLoading, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state ?? {}) as LoginLocationState;

  const [userId, setUserId] = useState(state.registeredUserId ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { errors, validate } = useFormValidation(loginSchema, { userId, password });

  const target = state.from?.pathname;
  const redirectTo = pairing ? '/pair' : target && /^\/[a-z-]*$/.test(target) && target !== '/login' ? target : '/';
  if (!isLoading && isAuthenticated) {
    return <Navigate to={redirectTo} replace />;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const data = validate(event.currentTarget);
    if (!data) return;

    setSubmitting(true);
    try {
      await login(data);
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Invalid credentials. Please try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid min-h-screen grid-cols-1 bg-slate-50 lg:grid-cols-12">
      {/* Left Architectural Security Panel */}
      <div className="relative hidden flex-col justify-between overflow-hidden bg-[#0b1120] p-10 text-slate-200 lg:col-span-5 lg:flex xl:p-12">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(99,102,241,0.18),transparent_55%),radial-gradient(circle_at_bottom_left,rgba(16,185,129,0.12),transparent_50%)]"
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
              Security Operations Console
            </p>
          </div>
        </div>

        <div className="relative space-y-6">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-white xl:text-3xl">
              Govern local AI tools without leaking sensitive data.
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-400">
              Monitor workstation AI usage, enforce fail-closed redaction and
              blocking policies locally, and retain verifiable audit evidence.
            </p>
          </div>

          <div className="space-y-3.5 pt-2">
            <div className="flex items-start gap-3 rounded-xl border border-slate-800/90 bg-slate-900/50 p-3.5">
              <TerminalSquare className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div>
                <p className="text-xs font-semibold text-white">
                  Metadata-Only Telemetry
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  Raw prompts, source files, secrets, and shell commands never
                  leave enrolled endpoints.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-xl border border-slate-800/90 bg-slate-900/50 p-3.5">
              <ShieldHalf className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
              <div>
                <p className="text-xs font-semibold text-white">
                  Immutable Versioned Guardrails
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  Simulate ALLOW, WARN, REDACT, REQUIRE_APPROVAL, and BLOCK
                  rules before deploying to agents.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-xl border border-slate-800/90 bg-slate-900/50 p-3.5">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
              <div>
                <p className="text-xs font-semibold text-white">
                  Strict Workspace RBAC
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  Server-enforced OWNER, ADMIN, MEMBER, and read-only VIEWER
                  access across every endpoint.
                </p>
              </div>
            </div>
          </div>
        </div>

        <p className="relative text-xs text-slate-500">
          Zero-secret telemetry architecture &middot; Fail-closed by default
        </p>
      </div>

      {/* Right Sign-In Card */}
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
              <p className="text-xs text-slate-500">AI Data Governance</p>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200/90 bg-white p-7 shadow-sm sm:p-8">
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">
                {pairing ? 'Sign in to review pairing' : 'Sign in to your account'}
              </h1>
              <p className="mt-1.5 text-xs text-slate-500">
                Use your registered username or email address to access your
                governance workspaces.
              </p>
            </div>

            {state.notice && (
              <div
                role="status"
                className="mt-5 flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/90 px-3.5 py-3 text-xs text-emerald-900"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <span>{state.notice}</span>
              </div>
            )}

            {error && (
              <ErrorBanner
                title="Authentication failed"
                message={error}
                onDismiss={() => setError(null)}
                className="mt-5"
              />
            )}

            <form aria-busy={submitting} onSubmit={handleSubmit} noValidate className="mt-6 space-y-4">
              <FormField
                label="Username or Email"
                id="login-user-id"
                name="userId"
                type="text"
                autoComplete="username"
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                placeholder="operator@organization.test"
                required
                error={errors.userId}
                disabled={submitting}
              />
              <FormField
                label="Password"
                id="login-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                required
                minLength={6}
                onTogglePassword={() => setShowPassword(prev => !prev)}
                error={errors.password}
                disabled={submitting}
              />

              <button
                type="submit"
                disabled={submitting}
                className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {submitting ? 'Authenticating…' : 'Sign In'}
              </button>
            </form>
            <button disabled={submitting} className="w-full py-3 text-sm font-semibold text-indigo-700" onClick={() => {
              setError(null);
              setPassword('');
              setShowPassword(false);
              setReset('open');
            }}>Use a reset token</button>
            {reset === 'open' && <ResetPassword close={done => setReset(done ? 'done' : 'idle')} />}
            {reset === 'done' && <p role="status" className="text-sm text-emerald-800">Password reset. Sign in with your new password.</p>}

            <div className="mt-6 border-t border-slate-100 pt-5 text-center text-xs text-slate-500">
              Need an operator account?{' '}
              <Link
                to="/register"
                className="font-semibold text-indigo-600 hover:text-indigo-500"
              >
                Create an account
              </Link>
              {!import.meta.env?.VITE_LEGACY && <nav className="mt-4 flex justify-center gap-5 font-semibold text-indigo-700" aria-label="Help">
                <a href="/guide">Setup guide</a><a href="/status">Service status</a>
              </nav>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}