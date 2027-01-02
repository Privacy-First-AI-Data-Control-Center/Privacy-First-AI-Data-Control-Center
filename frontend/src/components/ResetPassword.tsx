import { useState, type FormEvent } from 'react';
import { FormField } from './ui/FormField';
import { resetSchema, useFormValidation } from '../lib/forms';
import { apiClient } from '../lib/api';
import { Modal } from './ui/Modal';

export default function ResetPassword({ close }: { close: (done: boolean) => void }) {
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
      <p>Use an existing reset token and at least six characters for your password. Request a token from Forgot password on the sign-in page.</p>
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