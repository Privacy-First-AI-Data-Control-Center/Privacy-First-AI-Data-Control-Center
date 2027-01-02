import { useState, type FormEvent } from 'react';
import { Building2, Loader2, User as UserIcon } from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { FormField } from './ui/FormField';
import { workspaceSchema, useFormValidation } from '../lib/forms';
import { getApiErrorMessage } from '../lib/api';
import type { WorkspaceType } from '../types/api';
import { ErrorBanner, Modal } from './ui';

export interface CreateWorkspaceModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
}

export function CreateWorkspaceModal({
  open,
  onClose,
  title = 'Create governance workspace',
  subtitle = 'Isolate enrolled devices, AI connectors, privacy policies, and audit trails inside a dedicated tenant.',
}: CreateWorkspaceModalProps) {
  const { createWorkspace } = useWorkspace();
  const [name, setName] = useState('');
  const [workspaceType, setWorkspaceType] = useState<WorkspaceType>('TEAM');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { errors, validate, resetValidation } = useFormValidation(workspaceSchema, { name, workspaceType });

  const resetAndClose = () => {
    if (submitting) return;
    resetValidation();
    setName('');
    setWorkspaceType('TEAM');
    setError(null);
    onClose();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const data = validate(event.currentTarget);
    if (!data) return;

    setSubmitting(true);
    try {
      await createWorkspace(data);
      resetValidation();
      setName('');
      setWorkspaceType('TEAM');
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to create workspace'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={resetAndClose}
      title={title}
      subtitle={subtitle}
      size="md"
    >
      <form noValidate aria-busy={submitting} onSubmit={handleSubmit} className="space-y-5">
        {error && (
          <ErrorBanner
            title="Could not create workspace"
            message={error}
            onDismiss={() => setError(null)}
          />
        )}

        <FormField
          label="Workspace Name"
          name="name"
          id="workspace-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g., Security Engineering"
          autoFocus
          required
          maxLength={100}
          error={errors.name}
          disabled={submitting}
        />

        <fieldset disabled={submitting}>
          <legend className="block text-xs font-semibold uppercase tracking-wider text-slate-600">
            Workspace Type
          </legend>
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              aria-pressed={workspaceType === 'TEAM'}
              onClick={() => setWorkspaceType('TEAM')}
              className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-all ${
                workspaceType === 'TEAM'
                  ? 'border-indigo-600 bg-indigo-50/60 ring-2 ring-indigo-600/15'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div
                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                  workspaceType === 'TEAM'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-500'
                }`}
              >
                <Building2 className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900">Team</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Multi-user RBAC roles, shared guardrails & audit logs.
                </p>
              </div>
            </button>

            <button
              type="button"
              aria-pressed={workspaceType === 'PERSONAL'}
              onClick={() => setWorkspaceType('PERSONAL')}
              className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-all ${
                workspaceType === 'PERSONAL'
                  ? 'border-indigo-600 bg-indigo-50/60 ring-2 ring-indigo-600/15'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div
                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                  workspaceType === 'PERSONAL'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-500'
                }`}
              >
                <UserIcon className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900">Personal</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Single-operator local AI guardrails & device telemetry.
                </p>
              </div>
            </button>
          </div>
        </fieldset>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={resetAndClose}
            disabled={submitting}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Create Workspace
          </button>
        </div>
      </form>
    </Modal>
  );
}