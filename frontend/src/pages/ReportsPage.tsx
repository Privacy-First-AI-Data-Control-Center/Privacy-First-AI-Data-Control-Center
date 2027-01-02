import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { z } from 'zod';
import { Card, ErrorBanner, Modal } from '../components/ui';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { hasPermission } from '../lib/rbac';
import type { Report, ReportRun } from '../types/api';

const types = [
  'EXECUTIVE_SUMMARY',
  'ACTIVITY_SUMMARY',
  'PRIVACY_FINDINGS',
  'POLICY_COMPLIANCE',
  'CONNECTOR_COVERAGE',
] as const;
const titleRule = z
  .string()
  .trim()
  .min(1, 'Enter a title.')
  .refine((v) => Array.from(v).length <= 160, 'Use at most 160 characters.');
const action =
  'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-indigo-700 disabled:opacity-50';

export function ReportsPage() {
  const { activeWorkspaceId, activeRole } = useWorkspace();
  if (!activeWorkspaceId || !hasPermission(activeRole, 'reports:view'))
    return <p>Select a workspace to view reports.</p>;
  return (
    <Library
      key={`${activeWorkspaceId}-${activeRole}`}
      workspace={activeWorkspaceId}
      manage={hasPermission(activeRole, 'reports:manage')}
    />
  );
}
function Library({
  workspace: w,
  manage,
}: {
  workspace: number;
  manage: boolean;
}) {
  const [items, setItems] = useState<Report[]>([]);
  const [selected, select] = useState<Report>();
  const [runs, setRuns] = useState<ReportRun[]>([]);
  const [editing, edit] = useState<Report>();
  const [deleting, confirmDelete] = useState(false);
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(true);
  const generation = useRef(0);
  const perform = useCallback(
    async (task: () => Promise<void>, message = '') => {
      const id = ++generation.current;
      setBusy(true);
      setError('');
      setNotice('');
      try {
        await task();
        if (generation.current === id) setNotice(message);
      } catch (e) {
        if (generation.current === id)
          setError(getApiErrorMessage(e, 'Report request failed.'));
      } finally {
        if (generation.current === id) setBusy(false);
      }
    },
    [],
  );
  const refresh = useCallback(
    () =>
      perform(async () => {
        const current = generation.current;
        const data = await apiClient.reports.list(w);
        if (generation.current === current) {
          setItems(data);
          select(undefined);
          edit(undefined);
          setInvalid('');
        }
      }),
    [perform, w],
  );
  useEffect(() => {
    void refresh();
    return () => {
      generation.current++;
    };
  }, [refresh]);
  function open(id: number) {
    void perform(async () => {
      const [item, history] = await Promise.all([
        apiClient.reports.get(w, id),
        apiClient.reports.listRuns(w, id),
      ]);
      select(item);
      setRuns(history);
    });
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const title = titleRule.safeParse(data.get('title'));
    if (!title.success) {
      setInvalid(title.error.issues[0].message);
      form.querySelector('input')?.focus();
      return;
    }
    const reportType = z.enum(types).parse(data.get('reportType'));
    const format = z.enum(['CSV', 'JSON']).parse(data.get('format'));
    const body = { title: title.data, definition: { reportType, format } };
    void perform(async () => {
      const saved = editing
        ? await apiClient.reports.update(w, editing.id, body)
        : await apiClient.reports.create(w, body);
      setItems((old) => [saved, ...old.filter((row) => row.id !== saved.id)]);
      if (selected?.id === saved.id) select(saved);
      form.reset();
      edit(undefined);
    }, 'Report saved.');
  }
  function download(report: Report, run: ReportRun) {
    void perform(async () => {
      const current = generation.current;
      const file = await apiClient.reports.downloadRun(w, report.id, run.id);
      if (current !== generation.current) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = `report-${report.id}-${run.id}.${report.definition.format.toLowerCase()}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, 'Download requested.');
  }
  return (
    <div className="grid gap-5 text-sm" aria-busy={busy}>
      {error && <ErrorBanner message={error} onDismiss={() => setError('')} />}
      <div role="status">{busy ? 'Loading reports…' : notice}</div>
      {manage && (
        <Card className="p-5">
          <form key={editing?.id ?? 'new'} onSubmit={save} noValidate>
            <fieldset
              disabled={busy}
              className="grid min-w-0 gap-4 sm:grid-cols-2"
            >
              <legend className="mb-4 text-lg font-semibold">
                {editing ? 'Edit definition' : 'New definition'}
              </legend>
              <div className="sm:col-span-2">
                <label htmlFor="report-title">Title</label>
                <input
                  className="mt-1 w-full"
                  id="report-title"
                  name="title"
                  defaultValue={editing?.title}
                  onChange={() => setInvalid('')}
                  aria-invalid={!!invalid}
                  aria-describedby="report-error"
                />
                <p id="report-error" className="text-red-700">
                  {invalid}
                </p>
              </div>
              <label>
                Type
                <select
                  className="mt-1 w-full"
                  name="reportType"
                  defaultValue={editing?.definition.reportType}
                >
                  {types.map((t) => (
                    <option key={t} value={t}>
                      {t.replaceAll('_', ' ').toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Format
                <select
                  className="mt-1 w-full"
                  name="format"
                  defaultValue={editing?.definition.format}
                >
                  <option>JSON</option>
                  <option>CSV</option>
                </select>
              </label>
              <button className="rounded-lg bg-indigo-600 p-3 font-semibold text-white disabled:opacity-50">
                {editing ? 'Save changes' : 'Create report'}
              </button>
              {editing && (
                <button
                  className={action}
                  type="button"
                  onClick={() => {
                    edit(undefined);
                    setInvalid('');
                  }}
                >
                  Cancel
                </button>
              )}
            </fieldset>
          </form>
        </Card>
      )}
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Saved reports</h2>
          <button className={action} disabled={busy} onClick={refresh}>
            Refresh
          </button>
        </div>
        {!busy && !error && !items.length && (
          <p className="pt-4">No saved reports yet.</p>
        )}
        {items.map((item) => (
          <button
            key={item.id}
            disabled={busy}
            onClick={() => open(item.id)}
            className="mt-3 flex w-full flex-wrap justify-between gap-2 border-t border-slate-200 pt-3 text-left"
          >
            <strong className="text-indigo-700">{item.title}</strong>
            <span>
              {item.definition.reportType.replaceAll('_', ' ')} ·{' '}
              {item.definition.format}
            </span>
          </button>
        ))}
      </Card>
      {selected && (
        <Card className="grid gap-4 p-5">
          <h2 className="text-lg font-semibold">
            {selected.title} · Run history
          </h2>
          {manage && (
            <div className="flex flex-wrap gap-2">
              <button
                className={action}
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const run = await apiClient.reports.triggerRun(
                      w,
                      selected.id,
                    );
                    setRuns((old) => [run, ...old]);
                  }, 'Run requested. Check its status below.')
                }
              >
                Run now
              </button>
              <button
                className={action}
                disabled={busy}
                onClick={() => {
                  edit(selected);
                  setInvalid('');
                  requestAnimationFrame(() =>
                    document.getElementById('report-title')?.focus(),
                  );
                }}
              >
                Edit
              </button>
              <button
                className={action}
                disabled={busy}
                onClick={() => confirmDelete(true)}
              >
                Delete
              </button>
            </div>
          )}
          {!runs.length && <p>No runs yet.</p>}
          {runs.map((run) => (
            <div className="flex flex-wrap items-center gap-3" key={run.id}>
              <span>
                #{run.id} · {run.status}
              </span>
              <button
                disabled={busy}
                className={action}
                onClick={() =>
                  void perform(async () => {
                    const fresh = await apiClient.reports.getRun(
                      w,
                      selected.id,
                      run.id,
                    );
                    setRuns((old) =>
                      old.map((r) => (r.id === run.id ? fresh : r)),
                    );
                  }, 'Run status refreshed.')
                }
              >
                Check status
              </button>
              {run.status === 'COMPLETED' && (
                <button
                  disabled={busy}
                  className={action}
                  onClick={() => download(selected, run)}
                >
                  Download
                </button>
              )}
            </div>
          ))}
          {manage && (
            <Modal
              title="Delete saved report?"
              open={deleting}
              onClose={() => confirmDelete(false)}
            >
              <p>{selected.title}</p>
              <button
                className={action}
                disabled={busy}
                onClick={() => {
                  confirmDelete(false);
                  void perform(async () => {
                    await apiClient.reports.remove(w, selected.id);
                    setItems((old) => old.filter((r) => r.id !== selected.id));
                    select(undefined);
                    edit(undefined);
                  }, 'Report deleted.');
                }}
              >
                Confirm deletion
              </button>
            </Modal>
          )}
        </Card>
      )}
    </div>
  );
}
