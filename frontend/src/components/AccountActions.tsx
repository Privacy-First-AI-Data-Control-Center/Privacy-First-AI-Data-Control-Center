import { useState } from 'react';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime } from '../lib/format';

const field =
  'min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const button =
  'rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50';
const panel =
  'space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-700';
const row =
  'flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3';
function useAction() {
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  async function run(task: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      setNotice(await task());
    } catch (err) {
      setNotice(getApiErrorMessage(err, 'Request failed. Please try again.'));
    } finally {
      setBusy(false);
    }
  }
  return {
    busy,
    run,
    feedback: notice && (
      <p role="status" className="text-sm">
        {notice}
      </p>
    ),
  };
}

export function EmailActions({ verified }: { verified?: () => Promise<void> }) {
  const { run, busy, feedback } = useAction();
  const [mode, setMode] = useState<'reset' | 'resend' | 'verify'>();
  return (
    <div className="mt-3 space-y-3 text-sm">
      <div className="flex flex-wrap justify-center gap-4 font-semibold text-indigo-700">
        {!verified && (
          <button disabled={busy} onClick={() => setMode('reset')}>
            Forgot password?
          </button>
        )}
        <button disabled={busy} onClick={() => setMode('verify')}>
          Verify email
        </button>
        <button disabled={busy} onClick={() => setMode('resend')}>
          Resend verification
        </button>
      </div>
      {mode && (
        <form
          key={mode}
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const value = String(
              new FormData(e.currentTarget).get('value'),
            ).trim();
            void run(async () => {
              if (mode === 'verify') {
                await apiClient.auth.verifyEmail(value);
                setMode(undefined);
                await verified?.();
                return 'Email verified.';
              }
              if (mode === 'reset') await apiClient.auth.forgotPassword(value);
              else await apiClient.auth.resendVerification(value);
              setMode(undefined);
              return mode === 'reset'
                ? 'If eligible, check your email and choose Use a reset token.'
                : 'If eligible, check your email and choose Verify email.';
            });
          }}
        >
          <input
            className={field}
            name="value"
            type={mode === 'verify' ? 'password' : 'email'}
            aria-label={
              mode === 'verify' ? 'Verification token' : 'Account email'
            }
            placeholder={
              mode === 'verify' ? 'Verification token' : 'Account email'
            }
            autoComplete="off"
            required
            disabled={busy}
          />
          <button className={button} disabled={busy}>
            {mode === 'verify' ? 'Confirm email' : 'Send email'}
          </button>
        </form>
      )}
      {feedback}
    </div>
  );
}

export function InvitationManager({ workspaceId }: { workspaceId: number }) {
  const { run, busy, feedback } = useAction();
  const [items, setItems] = useState<
    Awaited<ReturnType<typeof apiClient.invitations.list>>
  >([]);
  const [open, setOpen] = useState(false);
  async function reload() {
    setItems(await apiClient.invitations.list(workspaceId));
  }
  return (
    <section className={panel}>
      <button
        className="font-semibold text-indigo-700"
        aria-expanded={open}
        disabled={busy}
        onClick={() => {
          setOpen(!open);
          if (!open)
            void run(async () => {
              await reload();
              return '';
            });
        }}
      >
        Invite by email
      </button>
      {open && (
        <>
          <p>
            Recipients can accept in Account &amp; Workspace after verifying
            their email. Invitations expire in seven days.
          </p>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                data = new FormData(form);
              void run(async () => {
                await apiClient.invitations.send(
                  workspaceId,
                  String(data.get('email')).trim(),
                  String(data.get('role')),
                );
                form.reset();
                await reload();
                return 'Invitation created.';
              });
            }}
          >
            <input
              type="email"
              required
              name="email"
              aria-label="Invite email"
              placeholder="Email address"
              className={field}
            />
            <select name="role" aria-label="Invitation role" className={field}>
              <option>VIEWER</option>
              <option>MEMBER</option>
              <option>ADMIN</option>
            </select>
            <button className={button} disabled={busy}>
              Send invitation
            </button>
          </form>
          {items.map((i) => (
            <div key={i.id} className={row}>
              <span>
                {i.email} / {i.role} / Expires {formatDateTime(i.expiresAt)}
              </span>
              <button
                disabled={busy}
                className="text-red-700"
                onClick={() =>
                  void run(async () => {
                    await apiClient.invitations.cancel(workspaceId, i.id);
                    await reload();
                    return 'Invitation withdrawn.';
                  })
                }
              >
                Withdraw
              </button>
            </div>
          ))}
        </>
      )}
      {feedback}
    </section>
  );
}

export function AccountAccess({
  refresh,
}: {
  refresh: (id?: number) => Promise<unknown>;
}) {
  const { run, busy, feedback } = useAction();
  const [items, setItems] = useState<
    Awaited<ReturnType<typeof apiClient.invitations.inbox>>
  >([]);
  const [sessions, setSessions] = useState<
    Awaited<ReturnType<typeof apiClient.auth.sessions>>
  >([]);
  const [open, setOpen] = useState(false);
  async function reload() {
    const [invites, list] = await Promise.all([
      apiClient.invitations.inbox(),
      apiClient.auth.sessions(),
    ]);
    setItems(invites);
    setSessions(list);
  }
  return (
    <section className={panel}>
      <button
        className="font-semibold text-indigo-700"
        disabled={busy}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open)
            void run(async () => {
              await reload();
              return '';
            });
        }}
      >
        Invitations and active sessions
      </button>
      {open && (
        <>
          <EmailActions verified={reload} />
          <h3 className="font-semibold">Workspace invitations</h3>
          {!busy && !items.length && (
            <p>No invitations for your verified email.</p>
          )}
          {items.map((i) => (
            <div key={i.id} className={row}>
              <span>
                {i.name} / {i.role} / Expires {formatDateTime(i.expiresAt)}
              </span>
              <button
                className={button}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const accepted = await apiClient.invitations.accept(i.id);
                    await reload();
                    await refresh(accepted.workspaceId);
                    return 'Workspace joined.';
                  })
                }
              >
                Accept invitation
              </button>
            </div>
          ))}
          <h3 className="font-semibold">Active sessions</h3>
          {sessions.map((s) => (
            <div key={s.id} className={row}>
              <span>
                Started {formatDateTime(s.createdAt)} / Expires{' '}
                {formatDateTime(s.expiresAt)}
              </span>
              {s.current ? (
                <strong>This session</strong>
              ) : (
                <button
                  disabled={busy}
                  className="text-red-700"
                  onClick={() =>
                    void run(async () => {
                      await apiClient.auth.revokeSession(s.id);
                      await reload();
                      return 'Session revoked.';
                    })
                  }
                >
                  Revoke session
                </button>
              )}
            </div>
          ))}
        </>
      )}
      {feedback}
    </section>
  );
}
