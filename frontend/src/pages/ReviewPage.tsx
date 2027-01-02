import { useRef, useState, type FormEvent } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient, ApiError } from '../lib/api';
import { Card, ErrorBanner } from '../components/ui';
import type { AlertSeverity, Role } from '../types/api';

const severities: AlertSeverity[] = [
  'INFO',
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
];
const findingStatuses = ['OPEN', 'CONFIRMED', 'FALSE_POSITIVE', 'RESOLVED'];

// Never dump arbitrary response objects or nested event attributes to the screen.
const allowed = new Set([
  'scoreDelta',
  'capabilityCode',
  'availability',
  'evidenceSource',
  'observedAt',
  ...`id title name type displayName eventType eventId status actionType action decision severity category createdAt updatedAt lastSeenAt descriptionType dataType ruleType deviceId deviceName deviceStatus integrationId policyId policyVersionId decisionId connectorSlug slug platform format reasonCode resultCode effect code capability supported enabled isActive covered isStale total totalEvents totalDevices activeDevices coveredDevices coveragePercentage totalSupportedConnectors connectedConnectors activeIntegrations totalGaps score riskScore riskLevel totalFindings totalRules totalRisks riskType workspaceType retentionDays`.split(
    ' ',
  ),
]);
const groups = new Set(
  'results events policies integrations alerts reports summary devices items data findings actions decisions rules statistics capabilities activeConnectors byStatus bySeverity'.split(
    ' ',
  ),
);
type Entry = { group: string; fields: [string, string][] };
function project(value: unknown, group = '', depth = 0): Entry[] {
  if (depth > 4 || !value || typeof value !== 'object') return [];
  if (Array.isArray(value))
    return value.flatMap((v) => project(v, group, depth + 1));
  const fields: [string, string][] = [];
  const nested: Entry[] = [];
  for (const [key, v] of Object.entries(value)) {
    if (groups.has(key)) nested.push(...project(v, key, depth + 1));
    else if (
      (allowed.has(key) ||
        (['byStatus', 'bySeverity'].includes(group) &&
          typeof v === 'number' &&
          /^[A-Z_]+$/.test(key))) &&
      ['string', 'number', 'boolean'].includes(typeof v)
    )
      fields.push([
        key,
        key === 'deviceName'
          ? String(v)
          : String(v).slice(
              0,
              key === 'title'
                ? 510
                : key === 'name'
                  ? 300
                  : key === 'displayName'
                    ? 256
                    : 160,
            ),
      ]);
  }
  return fields.length ? [{ group, fields }, ...nested] : nested;
}
export function ReviewPage() {
  const { activeWorkspaceId, activeRole } = useWorkspace();
  return activeWorkspaceId && activeRole ? (
    <Review
      key={`${activeWorkspaceId}-${activeRole}`}
      w={activeWorkspaceId}
      role={activeRole}
    />
  ) : (
    <p>Select a workspace to start.</p>
  );
}
const positive = (s: string) =>
  /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s));
function Review({ w, role }: { w: number; role: Role }) {
  const [choice, choose] = useState('Workspace search');
  const [input, setInput] = useState('');
  const [other, setOther] = useState('');
  const [rows, setRows] = useState<Entry[]>();
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState(false);
  const [tried, attempt] = useState(false);
  const [page, setPage] = useState(0);
  const lock = useRef(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [invalidTitle, setInvalidTitle] = useState(false);
  const [pendingStatus, setPendingStatus] = useState('');
  const record = Object.fromEntries(rows?.[0]?.fields ?? []);
  const admin = role === 'OWNER' || role === 'ADMIN';
  const val = input.trim(),
    id = Number(val),
    version = Number(other);
  const options = [
    {
      title: 'Workspace search',
      field: 'Keyword',
      role: 'all',
      run: () =>
        apiClient.request(`/workspaces/${w}/search`, { query: { q: val } }),
    },
    {
      title: 'Monitoring coverage',
      field: '',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/monitoring/coverage`),
    },
    {
      title: 'Findings',
      field: '',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/findings`),
    },
    {
      title: 'Finding statistics',
      field: '',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/findings/statistics`),
    },
    {
      title: 'Policy decisions',
      field: '',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/policy-decisions`),
    },
    {
      title: 'Enforcement actions',
      field: '',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/enforcement-actions`),
    },
    {
      title: 'Risk findings',
      field: '',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/risk-findings`),
    },
    {
      title: 'Risk statistics',
      field: '',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/risk-statistics`),
    },
    {
      title: 'Risk rules',
      field: '',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/risk-rules`),
    },
    {
      title: 'Sensitive data types',
      field: '',
      role: 'all',
      run: () => apiClient.request(`/sensitive-data-type`),
    },
    {
      title: 'Workspace details',
      field: '',
      role: 'all',
      run: () => apiClient.workspaces.get(w),
    },
    {
      title: 'Alert',
      field: 'Alert ID',
      role: 'all',
      run: () => apiClient.alerts.get(w, id),
    },
    {
      title: 'Audit entry',
      field: 'Log ID',
      role: 'admin',
      run: () => apiClient.auditLogs.get(w, id),
    },
    {
      title: 'Connector',
      field: 'Connector ID',
      role: 'all',
      run: () => apiClient.connectors.get(id),
    },
    {
      title: 'Deletion request',
      field: 'Request ID',
      role: 'admin',
      run: () => apiClient.request(`/workspace/${w}/deletion-requests/${val}`),
    },
    {
      title: 'Device',
      field: 'Device ID',
      role: 'all',
      run: () => apiClient.devices.get(w, id),
    },
    {
      title: 'Device status',
      field: 'Device ID',
      role: 'all',
      run: () => apiClient.devices.status(w, id),
    },
    {
      title: 'Action details',
      field: 'Action ID',
      role: 'all',
      run: () =>
        apiClient.request(`/workspaces/${w}/enforcement-actions/${val}`),
    },
    {
      title: 'Decision actions',
      field: 'Decision ID',
      role: 'all',
      run: () =>
        apiClient.request(
          `/workspaces/${w}/policy-decisions/${val}/enforcement-actions`,
        ),
    },
    {
      title: 'Export',
      field: 'Export ID',
      role: 'admin',
      run: () => apiClient.request(`/workspace/${w}/exports/${val}`),
    },
    {
      title: 'Event findings',
      field: 'Event ID',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/events/${val}/findings`),
    },
    {
      title: 'Finding details',
      field: 'Finding ID',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/findings/${val}`),
    },
    {
      title: 'Integration',
      field: 'Integration ID',
      role: 'all',
      run: () => apiClient.integrations.get(w, id),
    },
    {
      title: 'Integration capabilities',
      field: 'Integration ID',
      role: 'all',
      run: () => apiClient.integrations.capabilities(w, id),
    },
    {
      title: 'Device coverage',
      field: 'Device ID',
      role: 'all',
      run: () =>
        apiClient.request(`/workspaces/${w}/monitoring/coverage/${val}`),
    },
    {
      title: 'Policy rules',
      field: 'Policy ID',
      role: 'all',
      run: () => apiClient.policies.rules(w, id, version),
    },
    {
      title: 'Event decisions',
      field: 'Event ID',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/events/${val}/decisions`),
    },
    {
      title: 'Decision details',
      field: 'Decision ID',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/policy-decisions/${val}`),
    },
    {
      title: 'Retention setting',
      field: 'Setting ID',
      role: 'member',
      run: () => apiClient.request(`/workspace/${w}/retention-settings/${val}`),
    },
    {
      title: 'Risk finding details',
      field: 'Finding ID',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/risk-findings/${val}`),
    },
    {
      title: 'Risk rule details',
      field: 'Rule ID',
      role: 'all',
      run: () => apiClient.request(`/workspaces/${w}/risk-rules/${val}`),
    },
    {
      title: 'Sensitive type details',
      field: 'Type ID',
      role: 'all',
      run: () => apiClient.request(`/sensitive-data-type/${val}`),
    },
  ].filter(
    (o) =>
      o.role === 'all' ||
      role === 'OWNER' ||
      role === 'ADMIN' ||
      (o.role === 'member' && role === 'MEMBER'),
  );
  const option = options.find((o) => o.title === choice)!;
  const search = option.field === 'Keyword',
    dual = choice === 'Policy rules';
  const valid =
    !option.field ||
    (search
      ? val.length > 0 && Array.from(val).length <= 120
      : positive(val) ||
        (choice === 'Finding details' &&
          /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(val)));
  const [nameError, setNameError] = useState('');
  const [riskError, setRiskError] = useState('');
  const riskLevels = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
  function clearFeedback() {
    setRiskError('');
    setNameError('');
    setProblem('');
    setNotice('');
    setInvalidTitle(false);
  }
  async function save(
    update: () => Promise<Record<string, string> | Entry[]>,
    message: string,
  ) {
    if (lock.current) return;
    clearFeedback();
    lock.current = true;
    setSaving(true);
    try {
      const changes = await update();
      setPage(0);
      setRows(
        Array.isArray(changes) ? changes : project({ ...record, ...changes }),
      );
      setNotice(message);
    } catch (error) {
      const code = error instanceof ApiError ? error.statusCode : 0;
      setProblem(
        code === 409
          ? 'Update conflict. Reload the record and try again.'
          : code === 400
            ? 'Update rejected. Check the fields and try again.'
            : 'Could not confirm the update. Reload the record.',
      );
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  const currentName =
    choice === 'Device'
      ? record.deviceName
      : choice === 'Integration'
        ? record.displayName
        : undefined;
  function refreshCapabilities() {
    if (
      lock.current ||
      !window.confirm(
        `Refresh integration #${id} from the connector catalog in workspace #${w}?`,
      )
    )
      return;
    void save(async () => {
      const snapshot = await apiClient.integrations.refreshCapabilities(w, id);
      if (!Array.isArray(snapshot)) throw Error();
      return project(snapshot);
    }, 'Capabilities refreshed from the connector catalog.');
  }
  function rename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const field = e.currentTarget.elements.namedItem(
      'label',
    ) as HTMLInputElement;
    const name = field.value.trim();
    if (!name) {
      setNameError('A name is required.');
      field.focus();
      return;
    }
    if (choice === 'Integration') {
      if (Array.from(name).length > 128) {
        setNameError('Use at most 128 characters.');
        field.focus();
        return;
      }
      void save(async () => {
        const result = await apiClient.integrations.update(w, id, {
          displayName: name,
        });
        if (result.id !== id || result.displayName !== name) throw Error();
        return { displayName: name };
      }, 'Integration updated.');
      return;
    }
    void save(async () => {
      const result = await apiClient.devices.update(w, id, {
        deviceName: name,
      });
      if (result !== 'updated successfully') throw Error();
      return { deviceName: name };
    }, 'Device updated.');
  }
  function saveAlert(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const field = form.elements.namedItem('title') as HTMLInputElement;
    const title = field.value.trim();
    const severity = new FormData(form).get('severity') as AlertSeverity;
    if (!title || Array.from(title).length > 255) {
      setInvalidTitle(true);
      field.focus();
      return;
    }
    if (!severities.includes(severity)) return;
    void save(async () => {
      const response = await apiClient.alerts.update(w, id, {
        title,
        severity,
      });
      if (response !== 'Alert updated successfully') throw Error();
      return { title, severity };
    }, 'Alert updated.');
  }
  function saveFinding(e: FormEvent) {
    e.preventDefault();
    if (
      lock.current ||
      !findingStatuses.includes(pendingStatus) ||
      pendingStatus === record.status
    )
      return;
    if (
      !window.confirm(
        `Change finding #${val} to ${pendingStatus} in workspace #${w}?`,
      )
    )
      return;
    void save(async () => {
      const result = await apiClient.request<{
        id: string | number;
        status: string;
      }>(`/workspaces/${w}/findings/${val}/status`, {
        method: 'PATCH',
        body: { status: pendingStatus },
      });
      if (String(result.id) !== val || result.status !== pendingStatus)
        throw Error();
      return { status: result.status };
    }, 'Finding status updated.');
  }
  const editRisk =
    choice === 'Risk rule details' &&
    record.id === val &&
    positive(val) &&
    riskLevels.includes(record.severity) &&
    ['true', 'false'].includes(record.enabled) &&
    !!record.name &&
    !!record.scoreDelta;
  function removeRisk() {
    if (
      !admin ||
      !editRisk ||
      lock.current ||
      !window.confirm(
        `Disable and remove risk rule #${id} from workspace #${w}? This also discards unsaved changes.`,
      )
    )
      return;
    void save(async () => {
      const result = await apiClient.request<{ deleted: boolean }>(
        `/workspaces/${w}/risk-rules/${val}`,
        { method: 'DELETE' },
      );
      if (result.deleted !== true) throw Error();
      return [];
    }, 'Risk rule disabled and removed.');
  }
  function saveRisk(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!admin || !rows || lock.current) return;
    clearFeedback();
    const form = e.currentTarget,
      data = new FormData(form);
    const invalid = (key: string) => {
      setRiskError(key);
      (form.elements.namedItem(key) as HTMLElement).focus();
    };
    const name = String(data.get('name')).trim(),
      raw = String(data.get('scoreDelta')).trim(),
      scoreDelta = Number(raw);
    const severity = String(data.get('severity')),
      enabled = data.has('enabled');
    if (!name || Array.from(name).length > 150) return invalid('name');
    if (
      !/^-?\d+$/.test(raw) ||
      scoreDelta < -2147483648 ||
      scoreDelta > 2147483647
    )
      return invalid('scoreDelta');
    if (!riskLevels.includes(severity)) return invalid('severity');
    const text = String(data.get('condition')).trim();
    const fields = { name, scoreDelta, severity, enabled };
    const body: Record<string, unknown> = Object.fromEntries(
      Object.entries(fields).filter(
        ([k, v]) => !editRisk || String(v) !== record[k],
      ),
    );
    if (text || !editRisk) {
      try {
        body.condition = JSON.parse(text);
      } catch {
        return invalid('condition');
      }
      if (
        !body.condition ||
        typeof body.condition !== 'object' ||
        Array.isArray(body.condition)
      )
        return invalid('condition');
    }
    if (!Object.keys(body).length)
      return setProblem('Change at least one field before saving.');
    type SavedRisk = typeof fields & { id: number };
    void save(
      async () => {
        const result = editRisk
          ? await apiClient.request<SavedRisk>(
              `/workspaces/${w}/risk-rules/${val}`,
              { method: 'PATCH', body },
            )
          : await apiClient.request<SavedRisk>(`/workspaces/${w}/risk-rules`, {
              method: 'POST',
              body,
            });
        if (
          !positive(String(result.id)) ||
          result.name !== name ||
          result.scoreDelta !== scoreDelta ||
          result.severity !== severity ||
          result.enabled !== enabled
        )
          throw Error();
        if (editRisk) {
          if (result.id !== id) throw Error();
          (form.elements.namedItem('condition') as HTMLTextAreaElement).value =
            '';
          return project(result);
        }
        form.reset();
        return [...project(result), ...rows];
      },
      editRisk ? 'Risk rule updated.' : 'Risk rule created.',
    );
  }
  function reset() {
    clearFeedback();
    setRows(undefined);
    fail(false);
    attempt(false);
    setPage(0);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (lock.current) return;
    attempt(true);
    clearFeedback();
    setPendingStatus('');
    if (!valid || (dual && !positive(other))) return;
    lock.current = true;
    setBusy(true);
    fail(false);
    setRows(undefined);
    setPage(0);
    try {
      const result = await option.run();
      const records = project(result);
      if (
        !records.length &&
        result &&
        typeof result === 'object' &&
        Object.keys(result).length &&
        !('totalMatches' in result) &&
        !Array.isArray(result)
      )
        throw Error();
      setRows(records);
    } catch {
      fail(true);
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return (
    <div className="grid gap-5 text-sm">
      <Card className="p-5">
        <form onSubmit={submit} noValidate>
          <fieldset
            disabled={busy || saving}
            className="grid min-w-0 gap-4 sm:grid-cols-2"
          >
            <label>
              Review
              <select
                className="mt-1 w-full"
                value={choice}
                onChange={(e) => {
                  reset();
                  choose(e.target.value);
                  setInput('');
                  setOther('');
                }}
              >
                {options.map((o) => (
                  <option key={o.title}>{o.title}</option>
                ))}
              </select>
            </label>
            {option.field && (
              <div>
                <label htmlFor="review-field">{option.field}</label>
                <input
                  className="mt-1 w-full"
                  id="review-field"
                  autoComplete="off"
                  value={input}
                  onChange={(e) => {
                    reset();
                    setInput(e.target.value);
                  }}
                  aria-invalid={tried && !valid}
                  aria-describedby="review-hint"
                />
                <p
                  id="review-hint"
                  className={
                    tried && !valid ? 'text-red-700' : 'text-slate-600'
                  }
                >
                  {search
                    ? 'Enter 1–120 characters. Use only non-sensitive keywords.'
                    : 'Enter the record ID from this workspace.'}
                </p>
              </div>
            )}
            {dual && (
              <label>
                Version ID
                <input
                  className="mt-1 w-full"
                  value={other}
                  onChange={(e) => {
                    reset();
                    setOther(e.target.value);
                  }}
                  aria-invalid={tried && !positive(other)}
                />
                {tried && !positive(other) && (
                  <span role="alert">Enter a positive version ID.</span>
                )}
              </label>
            )}
            <button className="self-start rounded-lg bg-indigo-600 p-3 font-semibold text-white disabled:opacity-50">
              {busy ? 'Loading…' : 'Show results'}
            </button>
          </fieldset>
        </form>
      </Card>
      {failed && (
        <ErrorBanner message="Could not load records. Check the selection and try again." />
      )}
      <p role="status">
        {busy
          ? 'Loading records…'
          : rows?.length
            ? `Showing ${page * 10 + 1}–${Math.min(rows.length, (page + 1) * 10)} of ${rows.length} returned summaries`
            : rows
              ? 'No matching records.'
              : ''}
      </p>
      {rows?.slice(page * 10, page * 10 + 10).map(({ group, fields }, i) => (
        <Card className="p-5" key={i}>
          <h2 className="mb-3 font-semibold capitalize">{group || choice}</h2>
          <dl className="grid gap-3 sm:grid-cols-3">
            {fields.map(([key, value]) => (
              <div key={key}>
                <dt className="text-xs capitalize text-slate-600">
                  {key.replace(/([A-Z])/g, ' $1')}
                </dt>
                <dd className="break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </Card>
      ))}
      {admin && rows && choice === 'Integration capabilities' && (
        <button
          type="button"
          disabled={saving}
          onClick={refreshCapabilities}
          className="rounded-lg bg-indigo-600 p-3 text-white disabled:opacity-50"
        >
          Refresh capabilities
        </button>
      )}
      {admin && record.id === val && currentName && (
        <Card className="p-5">
          <form onSubmit={rename} onChange={clearFeedback} noValidate>
            <fieldset disabled={saving} className="grid min-w-0 gap-3">
              <label htmlFor="review-name">{choice} name</label>
              <input
                id="review-name"
                className="min-w-0 rounded border p-2"
                name="label"
                key={currentName}
                defaultValue={currentName}
                aria-invalid={!!nameError}
                aria-describedby={nameError ? 'name-error' : undefined}
              />
              {nameError && (
                <p id="name-error" role="alert">
                  {nameError}
                </p>
              )}
              <button className="rounded-lg bg-indigo-600 p-3 text-white disabled:opacity-50">
                Save {choice.toLowerCase()}
              </button>
            </fieldset>
          </form>
        </Card>
      )}
      {choice === 'Alert' &&
        admin &&
        record.id === val &&
        severities.includes(record.severity as AlertSeverity) && (
          <Card className="p-5">
            <form onSubmit={saveAlert} onChange={clearFeedback} noValidate>
              <fieldset disabled={saving} className="grid min-w-0 gap-3">
                <label>
                  Alert title
                  <input
                    className="mt-1 w-full"
                    name="title"
                    defaultValue={record.title}
                    aria-invalid={invalidTitle}
                    aria-describedby={invalidTitle ? 'title-error' : undefined}
                  />
                </label>
                {invalidTitle && (
                  <p id="title-error" role="alert">
                    Enter 1–255 characters.
                  </p>
                )}
                <label>
                  Alert severity
                  <select
                    className="mt-1 w-full"
                    name="severity"
                    defaultValue={record.severity}
                  >
                    {severities.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <button className="rounded-lg bg-indigo-600 p-3 text-white disabled:opacity-50">
                  Save alert
                </button>
              </fieldset>
            </form>
          </Card>
        )}
      {choice === 'Finding details' &&
        (admin || role === 'MEMBER') &&
        record.id === val &&
        findingStatuses.includes(record.status) && (
          <Card className="p-5">
            <form onSubmit={saveFinding} className="grid gap-3">
              <label>
                Finding status
                <select
                  className="mt-1 w-full"
                  disabled={saving}
                  value={pendingStatus || record.status}
                  onChange={(e) => {
                    clearFeedback();
                    setPendingStatus(e.target.value);
                  }}
                >
                  {findingStatuses.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <button
                disabled={
                  saving || !pendingStatus || pendingStatus === record.status
                }
                className="rounded-lg bg-indigo-600 p-3 text-white disabled:opacity-50"
              >
                Save status
              </button>
            </form>
          </Card>
        )}
      {admin && rows && (choice === 'Risk rules' || editRisk) && (
        <Card className="min-w-0 p-5">
          <form onSubmit={saveRisk} noValidate autoComplete="off">
            <fieldset
              disabled={saving}
              className="grid min-w-0 gap-3 sm:grid-cols-2"
            >
              <legend className="mb-2 font-semibold">
                Workspace risk scoring
              </legend>
              <p className="sm:col-span-2">
                Use non-sensitive metadata only. Risk scores do not override
                protection policies or hard blocks.
              </p>
              <div>
                <label htmlFor="risk-name">Rule name</label>
                <input
                  defaultValue={editRisk ? record.name : ''}
                  id="risk-name"
                  className="mt-1 w-full"
                  name="name"
                  aria-invalid={riskError === 'name'}
                />
                {riskError === 'name' && (
                  <p role="alert">Enter 1–150 characters.</p>
                )}
              </div>
              <div>
                <label htmlFor="risk-score">Score change</label>
                <input
                  id="risk-score"
                  className="mt-1 w-full"
                  name="scoreDelta"
                  defaultValue={editRisk ? record.scoreDelta : '0'}
                  aria-invalid={riskError === 'scoreDelta'}
                />
                {riskError === 'scoreDelta' && (
                  <p role="alert">
                    Enter a whole number from −2147483648 to 2147483647.
                  </p>
                )}
              </div>
              <label>
                Risk severity
                <select
                  defaultValue={editRisk ? record.severity : 'LOW'}
                  className="mt-1 w-full"
                  name="severity"
                >
                  {riskLevels.map((level) => (
                    <option key={level}>{level}</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2">
                <input
                  defaultChecked={editRisk && record.enabled === 'true'}
                  name="enabled"
                  type="checkbox"
                />
                Enabled
              </label>
              <div className="sm:col-span-2">
                <label htmlFor="risk-condition">Condition (JSON object)</label>
                <textarea
                  className="mt-1 w-full rounded-lg border p-3 font-mono"
                  id="risk-condition"
                  name="condition"
                  aria-invalid={riskError === 'condition'}
                />
                {editRisk && (
                  <p>
                    Leave blank to keep the existing condition. Enter a new
                    object to replace it entirely.
                  </p>
                )}
                {riskError === 'condition' && (
                  <p role="alert">
                    Enter a JSON object, not a list or a single value.
                  </p>
                )}
              </div>
              <button className="rounded-lg bg-indigo-600 p-3 text-white disabled:opacity-50">
                {editRisk ? 'Save risk rule' : 'Create risk rule'}
              </button>
              {editRisk && (
                <button
                  type="button"
                  onClick={removeRisk}
                  className="rounded-lg border border-red-700 p-3 text-red-800 disabled:opacity-50"
                >
                  Remove risk rule
                </button>
              )}
            </fieldset>
          </form>
        </Card>
      )}
      {problem && <p role="alert">{problem}</p>}
      {(saving || notice) && <p role="status">{saving ? 'Saving…' : notice}</p>}
      {rows && rows.length > 10 && (
        <nav className="flex gap-5 text-indigo-700">
          <button disabled={!page} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <button
            disabled={(page + 1) * 10 >= rows.length}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </div>
  );
}
