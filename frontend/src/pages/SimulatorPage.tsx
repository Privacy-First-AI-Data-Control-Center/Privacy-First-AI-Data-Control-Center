import {useLive} from '../lib/live';
import type {Device} from '../types/api';
import { useRef, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FlaskConical,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingState,
  PolicyEffectBadge,
} from '../components/ui';
import { useWorkspace } from '../context/WorkspaceContext';
import { ApiError, apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { hasPermission } from '../lib/rbac';
import type {
  Policy,
  PolicyVersion,
  SimulatePolicyRequest,
  SimulatePolicyResponse,
  TestPolicyRequest,
  TestPolicyResponse,
} from '../types/api';

type SimulatorMode = 'workspace' | 'policy';

interface SyntheticPreset {
  id: string;
  label: string;
  description: string;
  payload: {
    connector: string;
    eventType: string;
    toolName: string;
    pathClass: string;
    commandRiskLevel: string;
    categories: string[];
  };
}

interface SimulationHistoryEntry {
  id: string;
  timestamp: string;
  label: string;
  request: SimulatePolicyRequest;
  response: SimulatePolicyResponse;
}

const SYNTHETIC_PRESETS: readonly SyntheticPreset[] = [
  {
    id: 'protected-secret-read',
    label: 'Protected Secret File Read',
    description: 'Simulates an AI tool reading a classified .env / secret file path.',
    payload: {
      connector: 'claude-code',
      eventType: 'file.read',
      toolName: 'Read',
      pathClass: 'ENV_FILE',
      commandRiskLevel: '',
      categories: ['SENSITIVE_FILE'],
    },
  },
  {
    id: 'high-risk-command',
    label: 'High-Risk Destructive Command',
    description: 'Simulates a shell execution flagged as high command risk.',
    payload: {
      connector: 'claude-code',
      eventType: 'tool.command.started',
      toolName: 'Bash',
      pathClass: '',
      commandRiskLevel: 'high',
      categories: ['DANGEROUS_COMMAND'],
    },
  },
  {
    id: 'normal-source-read',
    label: 'Normal Source File Read',
    description: 'Simulates routine source code inspection with no sensitive flags.',
    payload: {
      connector: 'claude-code',
      eventType: 'file.read',
      toolName: 'Read',
      pathClass: 'SOURCE_FILE',
      commandRiskLevel: '',
      categories: [],
    },
  },
  {
    id: 'external-api-call',
    label: 'External API Network Call',
    description: 'Simulates an outbound network fetch to an external API endpoint.',
    payload: {
      connector: 'cursor',
      eventType: 'network.request',
      toolName: 'WebFetch',
      pathClass: '',
      commandRiskLevel: '',
      categories: ['EXTERNAL_API'],
    },
  },
];

const SUGGESTED_CATEGORIES = [
  'SENSITIVE_FILE',
  'DANGEROUS_COMMAND',
  'EXTERNAL_API',
  'API_KEY',
  'PRIVATE_KEY',
  'PII',
  'CREDENTIAL',
] as const;

const PATH_CLASS_OPTIONS = [
  '',
  'ENV_FILE',
  'PRIVATE_KEY',
  'CREDENTIALS_FILE',
  'SOURCE_FILE',
  'CONFIG_FILE',
  'BUILD_ARTIFACT',
] as const;

const COMMAND_RISK_OPTIONS = ['', 'low', 'medium', 'high', 'critical'] as const;

export function SimulatorPage() {
  const { activeWorkspaceId, activeRole } = useWorkspace();
  return <WorkspaceSimulator key={`${activeWorkspaceId}:${activeRole}`} />;
}

function WorkspaceSimulator() {
  const { activeWorkspace, activeWorkspaceId, activeRole } = useWorkspace();
  const canTestSinglePolicy = hasPermission(activeRole, 'policies:simulate');

  const [mode, setMode] = useState<SimulatorMode>('workspace');

  // Workspace simulator form fields (strictly allowlisted synthetic metadata)
  const {data:devices,stale:devicesStale}=useLive<Device>(activeWorkspaceId?`/workspaces/${activeWorkspaceId}/devices`:null,30000);
  const [deviceId,setDeviceId]=useState('');
  const [connector, setConnector] = useState('claude-code');
  const [eventType, setEventType] = useState('file.read');
  const [toolName, setToolName] = useState('Read');
  const [pathClass, setPathClass] = useState('ENV_FILE');
  const [commandRiskLevel, setCommandRiskLevel] = useState('');
  const [categories, setCategories] = useState<string[]>(['SENSITIVE_FILE']);
  const [customCategory, setCustomCategory] = useState('');
  const [activePresetId, setActivePresetId] = useState<string | null>(
    'protected-secret-read',
  );

  // Simulation result & history
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<SimulatePolicyResponse | null>(null);
  const [history, setHistory] = useState<SimulationHistoryEntry[]>([]);

  // Specific policy version test mode state
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [policiesLoading, setPoliciesLoading] = useState(false);
  const [selectedPolicyId, setSelectedPolicyId] = useState<number | ''>('');
  const [versions, setVersions] = useState<PolicyVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [selectedVersionId, setSelectedVersionId] = useState<number | ''>('');
  const [testEventType, setTestEventType] = useState('file.read');
  const [testIntegration, setTestIntegration] = useState('claude-code');
  const [testSensitiveTypes, setTestSensitiveTypes] = useState('SENSITIVE_FILE');
  const [testingPolicy, setTestingPolicy] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestPolicyResponse | null>(null);

  const previewSession = useRef(0);
  useEffect(() => {
    setTestingPolicy(false);
    setTestResult(null);
    setTestError(null);
    setSelectedPolicyId('');
    setPolicies([]);
    if (mode !== 'policy' || !activeWorkspaceId || !canTestSinglePolicy) return;
    const session = previewSession.current;
    setPoliciesLoading(true);
    void apiClient.policies.list(activeWorkspaceId).then(list => {
      if (session !== previewSession.current) return;
      const policies = Array.isArray(list) ? list : [];
      setPolicies(policies);
      setSelectedPolicyId(policies[0]?.id ?? '');
    }).catch(() => {
      if (session === previewSession.current) setTestError('Failed to load workspace policies. Reopen this tab to retry.');
    }).finally(() => {
      if (session === previewSession.current) setPoliciesLoading(false);
    });
    return () => { previewSession.current++; };
  }, [mode, activeWorkspaceId, canTestSinglePolicy]);

  useEffect(() => {
    if (mode !== 'policy' || !activeWorkspaceId || selectedPolicyId === '') {
      setVersions([]);
      setSelectedVersionId('');
      return;
    }

    let cancelled = false;
    async function loadVersions() {
      setVersions([]);
      setSelectedVersionId('');
      setTestError(null);
      setVersionsLoading(true);
      try {
        const list = await apiClient.policies.versions(
          activeWorkspaceId!,
          Number(selectedPolicyId),
        );
        if (cancelled) return;
        const sorted = Array.isArray(list)
          ? [...list].sort((a, b) => b.versionNumber - a.versionNumber)
          : [];
        setVersions(sorted);
        setSelectedVersionId(sorted[0]?.id ?? '');
      } catch (err) {
        if (!cancelled) {
          setTestError(
            getApiErrorMessage(err, 'Failed to load policy versions'),
          );
        }
      } finally {
        if (!cancelled) setVersionsLoading(false);
      }
    }

    void loadVersions();
    return () => {
      cancelled = true;
    };
  }, [mode, activeWorkspaceId, selectedPolicyId]);

  const applyPreset = (preset: SyntheticPreset) => {
    setActivePresetId(preset.id);
    setConnector(preset.payload.connector);
    setEventType(preset.payload.eventType);
    setToolName(preset.payload.toolName);
    setPathClass(preset.payload.pathClass);
    setCommandRiskLevel(preset.payload.commandRiskLevel);
    setCategories([...preset.payload.categories]);
    setSimError(null);
  };

  const toggleCategory = (cat: string) => {
    setActivePresetId(null);
    setCategories((prev) =>
      prev.includes(cat) ? prev.filter((item) => item !== cat) : [...prev, cat],
    );
  };

  const handleAddCustomCategory = () => {
    const cleaned = customCategory
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '_');
    if (!cleaned) return;
    setActivePresetId(null);
    setCategories((prev) => (prev.includes(cleaned) ? prev : [...prev, cleaned]));
    setCustomCategory('');
  };

  const buildAllowlistedPayload = (): SimulatePolicyRequest => {
    const payload: SimulatePolicyRequest = {};
    if(deviceId)payload.deviceId=deviceId;
    if (connector.trim()) payload.connector = connector.trim();
    if (eventType.trim()) payload.eventType = eventType.trim();
    if (toolName.trim()) payload.toolName = toolName.trim();
    if (pathClass.trim()) payload.pathClass = pathClass.trim();
    if (commandRiskLevel.trim()) payload.commandRiskLevel = commandRiskLevel.trim();
    payload.categories = [...categories];
    return payload;
  };

  const handleRunSimulation = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId) return;

    const payload = buildAllowlistedPayload();
    setSimulating(true);
    setSimError(null);

    try {
      const response = await apiClient.policies.simulate(
        activeWorkspaceId,
        payload,
      );
      setSimResult(response);
      const presetName =
        SYNTHETIC_PRESETS.find((p) => p.id === activePresetId)?.label ??
        `${payload.connector || 'any'} · ${payload.eventType || 'synthetic event'}`;
      setHistory((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: new Date().toISOString(),
          label: presetName,
          request: payload,
          response,
        },
        ...prev.slice(0, 9),
      ]);
    } catch (err) {
      setSimError(
        getApiErrorMessage(err, 'Failed to run synthetic policy simulation'),
      );
    } finally {
      setSimulating(false);
    }
  };

  const handleRunPolicyTest = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || selectedPolicyId === '' || !canTestSinglePolicy ||
        testingPolicy || versionsLoading || selectedVersionId === '') {
      return;
    }

    const sensitiveList = testSensitiveTypes
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const payload: TestPolicyRequest = {
      versionId: selectedVersionId,
      ...(testEventType.trim() ? { eventType: testEventType.trim() } : {}),
      ...(testIntegration.trim() ? { integration: testIntegration.trim() } : {}),
      ...(sensitiveList.length > 0 ? { sensitiveTypes: sensitiveList } : {}),
    };

    const session = previewSession.current;
    setTestingPolicy(true);
    setTestResult(null);
    setTestError(null);
    try {
      const response = await apiClient.policies.test(
        activeWorkspaceId,
        Number(selectedPolicyId),
        payload,
      );
      if (session !== previewSession.current) return;
      if (response.versionId !== payload.versionId) {
        setTestError('The server returned a different version. Reselect the version and try again.');
        return;
      }
      setTestResult(response);
    } catch (err) {
      if (session !== previewSession.current) return;
      setTestError(
        err instanceof ApiError && err.statusCode === 409
          ? 'Version conflict. Check the selected version before retrying.'
          : 'Could not test this version. Check the inputs and try again.',
      );
    } finally {
      if (session === previewSession.current) setTestingPolicy(false);
    }
  };

  const restoreHistoryEntry = (entry: SimulationHistoryEntry) => {
    setMode('workspace');
    setActivePresetId(null);
    setDeviceId(entry.request.deviceId??'');
    setConnector(entry.request.connector ?? '');
    setEventType(entry.request.eventType ?? '');
    setToolName(entry.request.toolName ?? '');
    setPathClass(entry.request.pathClass ?? '');
    setCommandRiskLevel(entry.request.commandRiskLevel ?? '');
    setCategories(entry.request.categories ?? []);
    setSimResult(entry.response);
  };

  return (
    <div className="space-y-5">
      {/* Mandatory Prominent Amber Safety Banner */}
      <div
        role="alert"
        className="flex items-start gap-3 rounded-xl border-2 border-amber-300 bg-amber-50 px-4 py-3.5 text-amber-950 shadow-2xs"
      >
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700 ring-1 ring-amber-300">
          <AlertTriangle className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <p className="text-xs font-bold tracking-wide text-amber-950">
            Synthetic Payloads Only — Never enter real API keys, credentials,
            source code, or production secrets.
          </p>
          <p className="mt-1 text-xs leading-relaxed text-amber-900/90">
            This dry-run simulator transmits only allowlisted synthetic metadata
            classifications (connector, event type, tool name, path class,
            command risk level, and category labels) and writes zero events to
            storage.
          </p>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Policy simulator modes"
          className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-2xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'workspace'}
            onClick={() => setMode('workspace')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              mode === 'workspace'
                ? 'bg-indigo-600 text-white shadow-2xs'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <FlaskConical className="h-3.5 w-3.5" />
            Workspace Simulation (All Active Policies)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'policy'}
            onClick={() => setMode('policy')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              mode === 'policy'
                ? 'bg-indigo-600 text-white shadow-2xs'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Test Specific Policy Version
          </button>
        </div>

        {activeWorkspace && (
          <Badge variant="neutral" size="md">
            Evaluating workspace: {activeWorkspace.name}
          </Badge>
        )}
      </div>

      {!activeWorkspaceId ? (
        <EmptyState
          icon={<FlaskConical className="h-5 w-5" />}
          title="No active workspace selected"
          description="Select a workspace from the sidebar to simulate synthetic policy scenarios."
        />
      ) : mode === 'workspace' ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Column: Presets + Synthetic Form */}
          <div className="space-y-5 lg:col-span-7">
            <Card>
              <CardHeader
                title="Synthetic Scenario Presets"
                subtitle="One-click sanitized scenarios modeled after common AI coding assistant actions."
              />
              <CardContent>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {SYNTHETIC_PRESETS.map((preset) => {
                    const selected = activePresetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyPreset(preset)}
                        className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition-all ${
                          selected
                            ? 'border-indigo-400 bg-indigo-50/70 ring-1 ring-indigo-300'
                            : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/80'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-900">
                            {preset.label}
                          </span>
                          <Sparkles
                            className={`h-3.5 w-3.5 shrink-0 ${
                              selected ? 'text-indigo-600' : 'text-slate-400'
                            }`}
                          />
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                          {preset.description}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1">
                          <Badge variant="neutral" className="font-mono">
                            {preset.payload.connector}
                          </Badge>
                          <Badge variant="info" className="font-mono">
                            {preset.payload.eventType}
                          </Badge>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader
                title="Allowlisted Synthetic Metadata Input"
                subtitle="Only structured classification fields are submitted to POST /policy/simulate."
              />
              <CardContent>
                <form
                  onSubmit={(e) => void handleRunSimulation(e)}
                  className="space-y-4"
                >
                  <label className="block text-sm">Simulate for device
                   <select aria-label="Simulate for device" value={deviceId} onChange={e=>setDeviceId(e.target.value)} className="block w-full rounded border p-2">
                   <option value="">Workspace defaults only</option>
                   {devices?.map(d=><option key={d.id} value={d.id}>{d.deviceName} · #{d.id}</option>)}
                   </select></label>
                  {devicesStale&&<p>Device list unavailable or stale.</p>}
                  <p className="text-xs">Only active metadata rules are evaluated here. Local file and command pattern matching and hook behavior require a test on the computer.</p>
                  {simError && (
                    <ErrorBanner
                      title="Simulation failed"
                      message={simError}
                      onDismiss={() => setSimError(null)}
                    />
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor="sim-connector"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Connector
                      </label>
                      <input
                        id="sim-connector"
                        type="text"
                        value={connector}
                        onChange={(e) => {
                          setActivePresetId(null);
                          setConnector(e.target.value);
                        }}
                        placeholder="claude-code, cursor, codex"
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="sim-event-type"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Event Type
                      </label>
                      <input
                        id="sim-event-type"
                        type="text"
                        value={eventType}
                        onChange={(e) => {
                          setActivePresetId(null);
                          setEventType(e.target.value);
                        }}
                        placeholder="file.read, tool.command.started, network.request"
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="sim-tool-name"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Tool Name
                      </label>
                      <input
                        id="sim-tool-name"
                        type="text"
                        value={toolName}
                        onChange={(e) => {
                          setActivePresetId(null);
                          setToolName(e.target.value);
                        }}
                        placeholder="Read, Bash, WebFetch, Write"
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="sim-path-class"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Path Classification (never raw file paths)
                      </label>
                      <select
                        id="sim-path-class"
                        value={pathClass}
                        onChange={(e) => {
                          setActivePresetId(null);
                          setPathClass(e.target.value);
                        }}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      >
                        {PATH_CLASS_OPTIONS.map((opt) => (
                          <option key={opt || 'none'} value={opt}>
                            {opt || '— None —'}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="sim-command-risk"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Command Risk Level
                      </label>
                      <select
                        id="sim-command-risk"
                        value={commandRiskLevel}
                        onChange={(e) => {
                          setActivePresetId(null);
                          setCommandRiskLevel(e.target.value);
                        }}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      >
                        {COMMAND_RISK_OPTIONS.map((opt) => (
                          <option key={opt || 'none'} value={opt}>
                            {opt || '— None —'}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Synthetic Categories Selector */}
                  <div>
                    <p className="text-xs font-semibold text-slate-700">
                      Synthetic Risk Categories
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {SUGGESTED_CATEGORIES.map((cat) => {
                        const active = categories.includes(cat);
                        return (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => toggleCategory(cat)}
                            className={`rounded-full px-2.5 py-1 font-mono text-[11px] font-medium transition-colors ${
                              active
                                ? 'bg-indigo-600 text-white'
                                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            }`}
                          >
                            {active ? '✓ ' : '+ '}
                            {cat}
                          </button>
                        );
                      })}
                    </div>

                    {categories.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-slate-500">
                          Active:
                        </span>
                        {categories.map((cat) => (
                          <span
                            key={cat}
                            className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 font-mono text-[11px] font-medium text-indigo-700 ring-1 ring-inset ring-indigo-200"
                          >
                            {cat}
                            <button
                              type="button"
                              aria-label={`Remove category ${cat}`}
                              onClick={() => toggleCategory(cat)}
                              className="rounded-full p-0.5 hover:bg-indigo-100"
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="mt-2.5 flex items-center gap-2">
                      <input
                        type="text"
                        aria-label="Add custom synthetic category label"
                        value={customCategory}
                        onChange={(e) => setCustomCategory(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddCustomCategory();
                          }
                        }}
                        placeholder="Add synthetic tag (e.g., SECRET_PATTERN)"
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                      <button
                        type="button"
                        onClick={handleAddCustomCategory}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add Tag
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
                    <button
                      type="submit"
                      disabled={simulating}
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {simulating ? 'Evaluating Policies…' : 'Run Simulation'}
                    </button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </div>

          {/* Right Column: Live Result + Client-Side Session History */}
          <div className="space-y-5 lg:col-span-5">
            <Card className="border-indigo-200/80">
              <CardHeader
                title="Live Simulation Decision"
                subtitle="Evaluates all ACTIVE workspace policies by severity precedence."
              />
              <CardContent>
                {simulating ? (
                  <LoadingState compact label="Evaluating workspace policies…" />
                ) : !simResult ? (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-10 text-center">
                    <FlaskConical className="mx-auto h-6 w-6 text-slate-400" />
                    <p className="mt-2.5 text-xs font-semibold text-slate-700">
                      Ready to simulate
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      Pick a synthetic scenario preset or adjust the allowlisted
                      fields and click <strong>Run Simulation</strong>.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          Metadata preview
                        </p>
                        <div className="mt-2">
                          <PolicyEffectBadge
                            effect={simResult.decision}
                            size="md"
                          />
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          Reason Code
                        </p>
                        <p className="mt-1.5 font-mono text-xs font-semibold text-slate-900">
                          {simResult.reasonCode}
                        </p>
                      </div>
                    </div>

                    {!!simResult.skippedPatternRules && (
                      <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
                        Local pattern rules skipped: {simResult.skippedPatternRules}. This partial result is not permission to proceed. Test on the device with synthetic data.
                      </p>
                    )}
                    <p className="text-sm text-slate-700">
                      The strongest matching effect wins: Block, Require approval, Redact, Warn, then Allow.
                      For equal effects, higher policy priority comes first, then newer policies and lower rule positions within each policy.
                      Device safeguards still apply. Hard blocks cannot be approved.
                    </p>
                    <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                        <dt className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                          Matched Policy
                        </dt>
                        <dd className="mt-1 text-xs font-semibold text-slate-900">
                          {simResult.matchedPolicyName ? (
                            <>
                              {simResult.matchedPolicyName}{' '}
                              {simResult.matchedPolicyId !== null && (
                                <span className="font-mono text-slate-500">
                                  (#{simResult.matchedPolicyId})
                                </span>
                              )}
                            </>
                          ) : simResult.matchedPolicyId !== null ? (
                            <span className="font-mono">
                              Policy #{simResult.matchedPolicyId}
                            </span>
                          ) : (
                            <span className="font-normal text-slate-500">
                              No evaluated metadata rule matched
                            </span>
                          )}
                        </dd>
                      </div>

                      <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                        <dt className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                          Matched Rule ID
                        </dt>
                        <dd className="mt-1 font-mono text-xs font-semibold text-slate-900">
                          {simResult.matchedRuleId !== null
                            ? `Rule #${simResult.matchedRuleId}`
                            : '—'}
                        </dd>
                      </div>
                    </dl>

                    <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                      <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                        Evaluated Categories
                      </p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {simResult.categories && simResult.categories.length > 0 ? (
                          simResult.categories.map((cat) => (
                            <Badge key={cat} variant="info" className="font-mono">
                              {cat}
                            </Badge>
                          ))
                        ) : (
                          <span className="text-xs text-slate-500">
                            No sensitive categories flagged
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Client-Side Session History */}
            <Card>
              <CardHeader
                title={`Session History (${history.length})`}
                subtitle="Stored strictly in memory for this browser session."
                action={
                  history.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setHistory([])}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      Clear
                    </button>
                  ) : undefined
                }
              />
              <CardContent>
                {history.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Recent synthetic runs will appear here for side-by-side
                    comparison.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {history.map((entry) => (
                      <li key={entry.id}>
                        <button
                          type="button"
                          onClick={() => restoreHistoryEntry(entry)}
                          className="w-full rounded-xl border border-slate-200 bg-white p-3 text-left transition-colors hover:border-indigo-300 hover:bg-slate-50"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-slate-900">
                              {entry.label}
                            </span>
                            {entry.response.skippedPatternRules ? (
                              <span className="shrink-0 text-xs text-amber-900">Partial preview</span>
                            ) : <PolicyEffectBadge effect={entry.response.decision} />}
                          </div>
                          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                            <span className="truncate font-mono">
                              {entry.response.reasonCode}
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1">
                              <Clock className="h-3 w-3" />
                              {formatDateTime(entry.timestamp)}
                            </span>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      ) : (
        /* Specific Policy Version Test Tab */
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="lg:col-span-7">
            <Card>
              <CardHeader
                title="Test Specific Policy Version"
                subtitle="Each enabled rule checks one field: event type, connector or sensitive type. This test ignores device, tool, path and pattern conditions. Use Workspace Simulation to compare active policies."
              />
              <CardContent>
                {!canTestSinglePolicy ? (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-xs text-slate-700">
                    <p className="font-semibold text-slate-900">
                      Single-policy version test requires MEMBER, ADMIN, or OWNER role
                    </p>
                    <p className="mt-1 leading-relaxed text-slate-600">
                      VIEWER accounts can still evaluate all active workspace
                      policies using the <strong>Workspace Simulation</strong>{' '}
                      tab.
                    </p>
                  </div>
                ) : policiesLoading ? (
                  <LoadingState compact label="Loading workspace policies…" />
                ) : policies.length === 0 && testError ? (
                  <ErrorBanner title="Policy list unavailable" message={testError} />
                ) : policies.length === 0 ? (
                  <EmptyState
                    icon={<ShieldCheck className="h-5 w-5" />}
                    title="No policies available to test"
                    description="Create a policy first before targeting an individual policy version."
                  />
                ) : (
                  <form
                    onSubmit={(e) => void handleRunPolicyTest(e)}
                    onChange={() => setTestResult(null)}
                    className="space-y-4"
                  >
                    {testError && (
                      <ErrorBanner
                        title="Policy version test failed"
                        message={testError}
                        onDismiss={() => setTestError(null)}
                      />
                    )}

                    <fieldset disabled={testingPolicy} className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="test-policy-select"
                          className="block text-xs font-semibold text-slate-700"
                        >
                          Target Policy
                        </label>
                        <select
                          id="test-policy-select"
                          value={selectedPolicyId}
                          onChange={(e) =>
                            setSelectedPolicyId(
                              e.target.value ? Number(e.target.value) : '',
                            )
                          }
                          className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                        >
                          {policies.map((pol) => (
                            <option key={pol.id} value={pol.id}>
                              {pol.name} ({pol.status})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="test-version-select"
                          className="block text-xs font-semibold text-slate-700"
                        >
                          Policy Version
                        </label>
                        <select
                          id="test-version-select"
                          disabled={versionsLoading || versions.length === 0}
                          value={selectedVersionId}
                          onChange={(e) =>
                            setSelectedVersionId(
                              e.target.value ? Number(e.target.value) : '',
                            )
                          }
                          className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 disabled:opacity-60"
                        >
                          {versions.length === 0 ? (
                            <option value="">{versionsLoading ? 'Loading versions…' : 'No versions available'}</option>
                          ) : (
                            versions.map((ver, idx) => (
                              <option key={ver.id} value={ver.id}>
                                v{ver.versionNumber}
                                {idx === 0 ? ' (Latest)' : ''}
                              </option>
                            ))
                          )}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="test-event-type"
                          className="block text-xs font-semibold text-slate-700"
                        >
                          Synthetic Event Type
                        </label>
                        <input
                          id="test-event-type"
                          type="text"
                          value={testEventType}
                          onChange={(e) => setTestEventType(e.target.value)}
                          placeholder="file.read"
                          className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="test-integration"
                          className="block text-xs font-semibold text-slate-700"
                        >
                          Integration / Connector
                        </label>
                        <input
                          id="test-integration"
                          type="text"
                          value={testIntegration}
                          onChange={(e) => setTestIntegration(e.target.value)}
                          placeholder="claude-code"
                          className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label
                          htmlFor="test-sensitive-types"
                          className="block text-xs font-semibold text-slate-700"
                        >
                          Synthetic Sensitive Types (comma-separated)
                        </label>
                        <input
                          id="test-sensitive-types"
                          type="text"
                          value={testSensitiveTypes}
                          onChange={(e) => setTestSensitiveTypes(e.target.value)}
                          placeholder="SENSITIVE_FILE, API_KEY"
                          className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
                        />
                      </div>
                    </fieldset>

                    <div className="flex justify-end border-t border-slate-100 pt-4">
                      <button
                        type="submit"
                        disabled={testingPolicy || versionsLoading || selectedPolicyId === '' || selectedVersionId === ''}
                        className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5" />
                        {testingPolicy
                          ? 'Testing Version…'
                          : 'Test Policy Version'}
                      </button>
                    </div>
                  </form>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="lg:col-span-5">
            <Card>
              <CardHeader
                title="Policy Version Test Result"
                subtitle="Field-only preview, not permission to act. Device protections and hard blocks still apply."
              />
              <CardContent>
                {testingPolicy ? (
                  <LoadingState compact label="Evaluating selected version…" />
                ) : !testResult ? (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-10 text-center text-xs text-slate-500">
                    Select a policy version and run a synthetic test to inspect
                    its decision.
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-4">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          Preview decision
                        </p>
                        <div className="mt-2">
                          <PolicyEffectBadge
                            effect={testResult.decision}
                            size="md"
                          />
                        </div>
                      </div>
                      <div className="text-right">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          Version ID
                        </p>
                        <p className="mt-1 font-mono text-xs font-semibold text-slate-900">
                          #{testResult.versionId}
                        </p>
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-white p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Evaluation Reason
                      </p>
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-800">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                        {testResult.reason}
                      </p>
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-white p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        Matched Rule IDs
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {testResult.matchedRuleIds &&
                        testResult.matchedRuleIds.length > 0 ? (
                          testResult.matchedRuleIds.map((ruleId) => (
                            <Badge
                              key={ruleId}
                              variant="indigo"
                              className="font-mono"
                            >
                              Rule #{ruleId}
                            </Badge>
                          ))
                        ) : (
                          <span className="text-xs text-slate-500">None</span>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

export default SimulatorPage;
