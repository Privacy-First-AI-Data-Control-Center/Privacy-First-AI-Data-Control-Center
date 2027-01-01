import { Presence } from '../components/Presence';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Eye,
  History,
  Layers,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingState,
  Modal,
  PolicyEffectBadge,
  ReadOnlyNotice,
  RoleGate,
  StatusBadge,
  TableSkeleton,
} from '../components/ui';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime, formatRelativeTime } from '../lib/format';
import { hasPermission } from '../lib/rbac';
import type {
  CreatePolicyRequest,
  CreatePolicyRuleRequest,
  Policy,
  PolicyRule,
  PolicyStatus,
  PolicyVersion,
  RuleEffect,
  RuleType,
} from '../types/api';

import { RuleScope, type Scope } from '../components/RuleScope';
import type { Device } from '../types/api';

type StatusFilter = 'ALL' | PolicyStatus;

const STATUS_TABS: readonly { value: StatusFilter; label: string }[] = [
  { value: 'ALL', label: 'All Policies' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'DISABLED', label: 'Disabled' },
  { value: 'ARCHIVED', label: 'Archived' },
];

const RULE_TYPES: readonly RuleType[] = [
  'SENSITIVE_DATA',
  'EVENT_TYPE',
  'INTEGRATION',
];

const RULE_EFFECTS: readonly RuleEffect[] = [
  'ALLOW',
  'WARN',
  'REQUIRE_APPROVAL',
  'REDACT',
  'BLOCK',
];

interface RuleDraft {
  id: string;
  ruleType: RuleType;
  effect: RuleEffect;
  filePatterns: string;
  commandPatterns: string;
  sensitiveTypes: string;
  scope: Scope;
  original?: PolicyRule;
  tools: string;
  eventTypes: string;
  position: number;
  enabled: boolean;
}

function createEmptyRuleDraft(position: number): RuleDraft {
  return {
    id: `rule-${Date.now()}-${position}-${Math.random().toString(36).slice(2, 7)}`,
    ruleType: 'SENSITIVE_DATA',
    effect: 'BLOCK',
    filePatterns: '',
    commandPatterns: '',
    sensitiveTypes: '',
    scope: {deviceIds:[], connectors:[]},
    tools: '',
    eventTypes: '',
    position,
    enabled: true,
  };
}

function strings(value:unknown):string[]{
 return Array.isArray(value)?value.map(String):value==null?[]:[String(value)];
}
function editDraft(rule:PolicyRule,index:number):RuleDraft {
 const c=rule.condition;
 return {...createEmptyRuleDraft(index),original:rule,ruleType:rule.ruleType,effect:rule.effect,position:rule.position,enabled:rule.enabled,
 filePatterns:strings(c.filePatterns).join(', '), commandPatterns:strings(c.commandPatterns).join(', '),
 sensitiveTypes:strings(c.sensitiveTypes).join(', '),eventTypes:strings(c.eventTypes).join(', '),tools:[...strings(c.tools),...strings(c.toolNames)].join(', '),
 scope:{deviceIds:strings(c.deviceIds),connectors:Array.from(new Set([...strings(c.connectors),...strings(c.integrations),...strings(c.connector)]))}};
}
function parseCsvList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function getVersionRules(version?: PolicyVersion | null): PolicyRule[] {
  if (!version) return [];
  if (Array.isArray(version.policy_rules)) return version.policy_rules;
  if (Array.isArray(version.rules)) return version.rules;
  const snapshotRules = version.definitionSnapshot?.rules;
  if (Array.isArray(snapshotRules)) {
    return snapshotRules as PolicyRule[];
  }
  return [];
}

function getPolicyLatestVersion(policy: Policy): PolicyVersion | null {
  if (policy.currentVersion) return policy.currentVersion;
  if (Array.isArray(policy.policy_versions) && policy.policy_versions.length > 0) {
    return [...policy.policy_versions].sort(
      (a, b) => b.versionNumber - a.versionNumber,
    )[0];
  }
  return null;
}

function formatConditionEntries(condition: Record<string, unknown> | undefined): Array<[string, string]> {
  if (!condition || typeof condition !== 'object') return [];
  return Object.entries(condition)
    .filter(([, value]) => {
      if (Array.isArray(value)) return value.length > 0;
      return value !== null && value !== undefined && String(value).trim() !== '';
    })
    .map(([key, value]) => [
      key,
      Array.isArray(value) ? value.map(String).join(', ') : String(value),
    ]);
}

export function PoliciesPage() {
  const { activeWorkspace, activeWorkspaceId, activeRole } = useWorkspace();
  const canManage = hasPermission(activeRole, 'policies:manage');

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Create Policy modal state
  const [editing,setEditing]=useState<number|null>(null);
  const [devices,setDevices]=useState<Device[]|null>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createDescription, setCreateDescription] = useState('');
  const [createPriority, setCreatePriority] = useState<number>(10);
  const [createStatus, setCreateStatus] = useState<PolicyStatus>('ACTIVE');
  const [ruleDrafts, setRuleDrafts] = useState<RuleDraft[]>([
    createEmptyRuleDraft(0),
  ]);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // Policy Detail & Version History modal state
  const [selectedPolicyId, setSelectedPolicyId] = useState<number | null>(null);
  const [detailPolicy, setDetailPolicy] = useState<
    (Policy & { currentVersion: PolicyVersion | null }) | null
  >(null);
  const [versions, setVersions] = useState<PolicyVersion[]>([]);
  const [inspectedVersion, setInspectedVersion] = useState<PolicyVersion | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [versionLoading, setVersionLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [mutatingPolicy, setMutatingPolicy] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const loadPolicies = useCallback(async () => {
    if (!activeWorkspaceId) {
      setPolicies([]);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.policies.list(
        activeWorkspaceId,
        statusFilter === 'ALL' ? undefined : statusFilter,
      );
      setPolicies(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load workspace policies'));
    } finally {
      setLoading(false);
    }
  }, [activeWorkspaceId, statusFilter]);

  useEffect(() => {
    void loadPolicies();
  }, [loadPolicies]);

  const loadPolicyDetail = useCallback(
    async (policyId: number) => {
      if (!activeWorkspaceId) return;
      setSelectedPolicyId(policyId);
      setDetailLoading(true);
      setDetailError(null);
      setConfirmDeleteOpen(false);
      try {
        const [policyRes, versionsRes] = await Promise.all([
          apiClient.policies.get(activeWorkspaceId, policyId),
          apiClient.policies.versions(activeWorkspaceId, policyId),
        ]);
        const sortedVersions = Array.isArray(versionsRes)
          ? [...versionsRes].sort((a, b) => b.versionNumber - a.versionNumber)
          : [];
        setDetailPolicy(policyRes);
        setVersions(sortedVersions);
        setInspectedVersion(
          policyRes.currentVersion ?? sortedVersions[0] ?? null,
        );
      } catch (err) {
        setDetailError(
          getApiErrorMessage(err, 'Failed to load policy details and versions'),
        );
      } finally {
        setDetailLoading(false);
      }
    },
    [activeWorkspaceId],
  );

  const handleInspectVersion = async (version: PolicyVersion) => {
    if (!activeWorkspaceId || !selectedPolicyId) return;
    if (
      detailPolicy?.currentVersion &&
      detailPolicy.currentVersion.id === version.id
    ) {
      setInspectedVersion(detailPolicy.currentVersion);
      return;
    }

    setVersionLoading(true);
    setDetailError(null);
    try {
      const fullVersion = await apiClient.policies.getVersion(
        activeWorkspaceId,
        selectedPolicyId,
        version.id,
      );
      setInspectedVersion(fullVersion);
    } catch (err) {
      setDetailError(
        getApiErrorMessage(err, 'Failed to load selected policy version'),
      );
    } finally {
      setVersionLoading(false);
    }
  };

  const handleActivateVersion = async (versionId: number) => {
    if (!activeWorkspaceId || !selectedPolicyId || !canManage) return;
    setMutatingPolicy(true);
    setDetailError(null);
    try {
      const activated = await apiClient.policies.activateVersion(
        activeWorkspaceId,
        selectedPolicyId,
        versionId,
      );
      setFeedback(
        `Activated version snapshot as v${activated.versionNumber} successfully.`,
      );
      await Promise.all([loadPolicyDetail(selectedPolicyId), loadPolicies()]);
    } catch (err) {
      setDetailError(
        getApiErrorMessage(err, 'Failed to activate selected policy version'),
      );
    } finally {
      setMutatingPolicy(false);
    }
  };

  const handleToggleStatus = async (policy: Policy) => {
    if (!activeWorkspaceId || !canManage) return;
    setMutatingPolicy(true);
    setDetailError(null);
    setError(null);
    try {
      if (policy.status === 'ACTIVE') {
        await apiClient.policies.disable(activeWorkspaceId, policy.id);
        setFeedback(`Policy "${policy.name}" disabled.`);
      } else {
        await apiClient.policies.enable(activeWorkspaceId, policy.id);
        setFeedback(`Policy "${policy.name}" enabled.`);
      }
      await loadPolicies();
      if (selectedPolicyId === policy.id) {
        await loadPolicyDetail(policy.id);
      }
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Failed to update policy status');
      if (selectedPolicyId === policy.id) {
        setDetailError(msg);
      } else {
        setError(msg);
      }
    } finally {
      setMutatingPolicy(false);
    }
  };

  const handleDeletePolicy = async () => {
    if (!activeWorkspaceId || !detailPolicy || !canManage) return;
    setMutatingPolicy(true);
    setDetailError(null);
    try {
      await apiClient.policies.delete(activeWorkspaceId, detailPolicy.id);
      setFeedback(`Policy "${detailPolicy.name}" archived and deleted.`);
      setSelectedPolicyId(null);
      setDetailPolicy(null);
      setConfirmDeleteOpen(false);
      await loadPolicies();
    } catch (err) {
      setDetailError(getApiErrorMessage(err, 'Failed to delete policy'));
    } finally {
      setMutatingPolicy(false);
    }
  };

  useEffect(()=>{
    if(!createOpen || !activeWorkspaceId)return;
    let active=true;
    apiClient.devices.list(activeWorkspaceId).then(rows=>{if(active)setDevices(rows)}).catch(()=>{if(active)setDevices(null)});
    return ()=>{active=false};
  },[createOpen,activeWorkspaceId]);
  const editPolicy=()=>{
    if(!detailPolicy)return;
    const rules=getVersionRules(detailPolicy.currentVersion);
    setEditing(detailPolicy.id);
    setCreateName(detailPolicy.name);
    setCreateDescription(detailPolicy.description??'');
    setCreateStatus(detailPolicy.status);
    setCreatePriority(detailPolicy.priority);
    setRuleDrafts(rules.map(editDraft));
    setCreateError(null);
    setSelectedPolicyId(null);
    setCreateOpen(true);
  };
  const resetCreateForm = () => {
    setEditing(null);
    setCreateName('');
    setCreateDescription('');
    setCreatePriority(10);
    setCreateStatus('ACTIVE');
    setRuleDrafts([createEmptyRuleDraft(0)]);
    setCreateError(null);
  };

  const handleOpenCreateModal = () => {
    resetCreateForm();
    setCreateOpen(true);
  };

  const updateRuleDraft = <K extends keyof RuleDraft>(
    draftId: string,
    field: K,
    value: RuleDraft[K],
  ) => {
    setRuleDrafts((prev) =>
      prev.map((draft) =>
        draft.id === draftId ? { ...draft, [field]: value } : draft,
      ),
    );
  };

  const handleAddRuleDraft = () => {
    setRuleDrafts((prev) => [...prev, createEmptyRuleDraft(prev.length)]);
  };

  const handleRemoveRuleDraft = (draftId: string) => {
    setRuleDrafts((prev) =>
      prev.length <= 1 ? prev : prev.filter((draft) => draft.id !== draftId),
    );
  };

  const handleCreatePolicy = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !canManage) return;

    const trimmedName = createName.trim();
    if (!trimmedName) {
      setCreateError('Policy name is required.');
      return;
    }

    const rules: CreatePolicyRuleRequest[] = [];
    for (let idx = 0; idx < ruleDrafts.length; idx += 1) {
      const draft = ruleDrafts[idx];
      const condition: Record<string,unknown>={...draft.original?.condition};
      delete condition.integrations;
      delete condition.connector;
      delete condition.connectors;
      delete condition.deviceIds;
      for(const field of ['filePatterns','commandPatterns','sensitiveTypes','eventTypes','tools'] as const){
        const prior=field==='tools'?[...strings(condition.tools),...strings(condition.toolNames)]:strings(condition[field]);
        if(draft[field]===prior.join(', '))continue;
        const items=parseCsvList(draft[field]);
        if(field==='tools'){delete condition.tools;delete condition.toolNames;if(items.length)condition.toolNames=items;}
        else if(items.length)condition[field]=items;else delete condition[field];
      }
      if(draft.scope.connectors.length)condition.connectors=draft.scope.connectors;
      if (Object.keys(condition).length === 0) {
        setCreateError(
          `Rule #${idx + 1} must specify at least one condition field (file patterns, command patterns, sensitive types, integrations, or event types).`,
        );
        return;
      }

      if(draft.scope.deviceIds.length)condition.deviceIds=draft.scope.deviceIds;
      rules.push({
        actionConfig:draft.original?.actionConfig??undefined,
        ruleType: draft.ruleType,
        effect: draft.effect,
        condition,
        position: Number.isFinite(draft.position)
          ? Math.max(0, Math.floor(draft.position))
          : idx,
        enabled: draft.enabled,
      });
    }

    const payload: CreatePolicyRequest = {
      name: trimmedName,
      description: createDescription.trim() || (editing ? '' : undefined),
      priority: Number.isFinite(createPriority) ? Math.floor(createPriority) : 0,
      status: createStatus,
      rules,
    };

    setCreating(true);
    setCreateError(null);
    try {
      if(editing){
        const saved=await apiClient.policies.update(activeWorkspaceId,editing,payload);
        setFeedback(`Saved version v${saved.versionNumber}. Check Devices for acknowledgment.`);
      }else{
        const created=await apiClient.policies.create(activeWorkspaceId,payload);
        setFeedback(`Created policy "${created.name}". Check Devices for acknowledgment.`);
      }
      setCreateOpen(false);
      await loadPolicies();
    } catch (err) {
      setCreateError(getApiErrorMessage(err, 'Failed to create policy'));
    } finally {
      setCreating(false);
    }
  };

  const inspectedRules = useMemo(
    () =>
      [...getVersionRules(inspectedVersion)].sort(
        (a, b) => (a.position ?? 0) - (b.position ?? 0),
      ),
    [inspectedVersion],
  );

  const memberReadOnlyNotice =
    activeRole === 'MEMBER' ? (
      <ReadOnlyNotice
        role="VIEWER"
        message="You have MEMBER access in this workspace. Policies are read-only for your role; OWNER or ADMIN permissions are required to create, modify, activate, or delete policies."
      />
    ) : (
      <ReadOnlyNotice />
    );

  return (
    <div className="space-y-5">
      {memberReadOnlyNotice}

      {feedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span className="font-medium">{feedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium text-emerald-700 hover:text-emerald-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <ErrorBanner
          title="Unable to load policies"
          message={error}
          onRetry={() => void loadPolicies()}
          onDismiss={() => setError(null)}
        />
      )}

      <Card>
        <CardHeader
          title="Versioned Privacy Policies"
          subtitle={
            activeWorkspace
              ? `Immutable guardrail rulesets and version snapshots for ${activeWorkspace.name}`
              : 'Select a workspace to inspect policies'
          }
          action={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadPolicies()}
                disabled={loading || !activeWorkspaceId}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
              <RoleGate permission="policies:manage">
                <button
                  type="button"
                  onClick={handleOpenCreateModal}
                  disabled={!activeWorkspaceId}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create Policy
                </button>
              </RoleGate>
            </div>
          }
        />

        {/* Status Filter Tabs */}
        <div className="border-b border-slate-100 bg-slate-50/60 px-5 py-3">
          <div
            role="tablist"
            aria-label="Filter policies by status"
            className="flex flex-wrap items-center gap-1.5"
          >
            {STATUS_TABS.map((tab) => {
              const active = statusFilter === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.value)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'bg-white text-slate-600 ring-1 ring-inset ring-slate-200 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <CardContent className="p-0">
          {!activeWorkspaceId ? (
            <div className="p-5">
              <EmptyState
                icon={<ShieldAlert className="h-5 w-5" />}
                title="No workspace selected"
                description="Select or create a workspace from the sidebar to view privacy policies."
              />
            </div>
          ) : loading && policies.length === 0 ? (
            <div className="p-5">
              <TableSkeleton rows={4} />
            </div>
          ) : policies.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<ShieldAlert className="h-5 w-5" />}
                title={
                  statusFilter === 'ALL'
                    ? 'No privacy policies configured yet'
                    : `No ${statusFilter.toLowerCase()} policies found`
                }
                description={
                  canManage
                    ? 'Create your first versioned policy to enforce local AI tool guardrails such as blocking secret file reads or destructive commands.'
                    : 'No policies match this status filter in the active workspace.'
                }
                action={
                  canManage ? (
                    <button
                      type="button"
                      onClick={handleOpenCreateModal}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Create Policy
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200/80 text-left text-xs">
                <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-3">
                      Policy
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Priority
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Latest Version
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Rule Effects Preview
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {policies.map((policy) => {
                    const latestVersion = getPolicyLatestVersion(policy);
                    const previewRules = getVersionRules(latestVersion);
                    const distinctEffects = Array.from(
                      new Set(previewRules.map((rule) => rule.effect)),
                    );

                    return (
                      <tr
                        key={policy.id}
                        onClick={() => void loadPolicyDetail(policy.id)}
                        className="cursor-pointer transition-colors hover:bg-slate-50/90"
                      >
                        <td className="px-5 py-3.5">
                          <div className="font-semibold text-slate-900">
                            {policy.name}
                          </div>
                          {policy.description && (
                            <p className="mt-0.5 max-w-md truncate text-xs text-slate-500">
                              {policy.description}
                            </p>
                          )}
                          <p className="mt-1 text-[11px] text-slate-400">
                            Updated {formatRelativeTime(policy.updatedAt)}
                          </p>
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <Badge variant="neutral" className="font-mono">
                            P{policy.priority}
                          </Badge>
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <StatusBadge status={policy.status} />
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          {latestVersion ? (
                            <Badge variant="indigo" className="font-mono">
                              <Layers className="h-3 w-3" />v
                              {latestVersion.versionNumber}
                            </Badge>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-slate-500">
                              <History className="h-3.5 w-3.5" />
                              Inspect history
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5">
                          {distinctEffects.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {distinctEffects.map((effect) => (
                                <PolicyEffectBadge
                                  key={effect}
                                  effect={effect}
                                />
                              ))}
                              <span className="text-[11px] text-slate-400">
                                ({previewRules.length}{' '}
                                {previewRules.length === 1 ? 'rule' : 'rules'})
                              </span>
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              Open to inspect rules
                            </span>
                          )}
                        </td>
                        <td
                          className="px-5 py-3.5 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void loadPolicyDetail(policy.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                            >
                              <Eye className="h-3.5 w-3.5 text-slate-500" />
                              Inspect
                            </button>
                            <RoleGate permission="policies:manage">
                              {policy.status !== 'ARCHIVED' && (
                                <button
                                  type="button"
                                  disabled={mutatingPolicy}
                                  onClick={() => void handleToggleStatus(policy)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                                >
                                  <Power className="h-3.5 w-3.5 text-indigo-600" />
                                  {policy.status === 'ACTIVE'
                                    ? 'Disable'
                                    : 'Publish'}
                                </button>
                              )}
                            </RoleGate>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Presence compact/>
      {/* Policy Detail & Version History Modal */}
      <Modal
        open={selectedPolicyId !== null}
        onClose={() => {
          setSelectedPolicyId(null);
          setDetailPolicy(null);
          setVersions([]);
          setInspectedVersion(null);
          setConfirmDeleteOpen(false);
        }}
        size="xl"
        title={detailPolicy ? detailPolicy.name : 'Policy Details & Versions'}
        subtitle={
          detailPolicy
            ? `Policy #${detailPolicy.id} · Priority ${detailPolicy.priority} · Updated ${formatDateTime(detailPolicy.updatedAt)}`
            : 'Loading immutable policy versions and rules'
        }
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {detailPolicy && (
                <RoleGate permission="policies:manage">
                  {detailPolicy.status !== 'ARCHIVED' && <button className="rounded-lg bg-indigo-600 px-3 py-2 text-xs text-white" disabled={mutatingPolicy} onClick={editPolicy}>Edit policy</button>}
                  {detailPolicy.status !== 'ARCHIVED' && (
                    <button
                      type="button"
                      disabled={mutatingPolicy}
                      onClick={() => void handleToggleStatus(detailPolicy)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50"
                    >
                      <Power className="h-3.5 w-3.5 text-indigo-600" />
                      {detailPolicy.status === 'ACTIVE' ? 'Disable Policy' : 'Publish policy'}
                    </button>
                  )}

                  {!confirmDeleteOpen ? (
                    <button
                      type="button"
                      disabled={mutatingPolicy}
                      onClick={() => setConfirmDeleteOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-100 disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete Policy
                    </button>
                  ) : (
                    <div className="inline-flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-1">
                      <span className="text-xs font-medium text-rose-800">
                        Archive & delete?
                      </span>
                      <button
                        type="button"
                        disabled={mutatingPolicy}
                        onClick={() => void handleDeletePolicy()}
                        className="rounded-md bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                      >
                        Confirm Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteOpen(false)}
                        className="text-xs font-medium text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </RoleGate>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setSelectedPolicyId(null);
                setConfirmDeleteOpen(false);
              }}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Close
            </button>
          </div>
        }
      >
        {detailLoading ? (
          <LoadingState compact label="Loading policy versions and rules…" />
        ) : detailError ? (
          <ErrorBanner
            title="Unable to load policy details"
            message={detailError}
            onRetry={
              selectedPolicyId
                ? () => void loadPolicyDetail(selectedPolicyId)
                : undefined
            }
          />
        ) : detailPolicy ? (
          <div className="space-y-5">
            {/* Summary header */}
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={detailPolicy.status} size="md" />
                  <Badge variant="neutral" size="md" className="font-mono">
                    Priority {detailPolicy.priority}
                  </Badge>
                  {detailPolicy.currentVersion && (
                    <Badge variant="indigo" size="md" className="font-mono">
                      Latest v{detailPolicy.currentVersion.versionNumber}
                    </Badge>
                  )}
                </div>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  {detailPolicy.description || 'No policy description provided.'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              {/* Immutable Version History column */}
              <div className="space-y-2.5 lg:col-span-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Immutable Version History ({versions.length})
                  </h4>
                </div>
                <div className="space-y-2">
                  {versions.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-slate-200 p-3 text-xs text-slate-500">
                      No versions recorded yet.
                    </p>
                  ) : (
                    versions.map((ver) => {
                      const isLatest =
                        detailPolicy.currentVersion?.id === ver.id;
                      const isSelected = inspectedVersion?.id === ver.id;

                      return (
                        <div
                          key={ver.id}
                          className={`rounded-xl border p-3 transition-colors ${
                            isSelected
                              ? 'border-indigo-300 bg-indigo-50/60'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => void handleInspectVersion(ver)}
                              className="flex items-center gap-2 text-left"
                            >
                              <span className="font-mono text-xs font-semibold text-slate-900">
                                v{ver.versionNumber}
                              </span>
                              {isLatest && (
                                <Badge variant="success" size="sm">
                                  Latest
                                </Badge>
                              )}
                            </button>
                            <RoleGate permission="policies:manage">
                              {!isLatest && detailPolicy.status !== 'ARCHIVED' && (
                                <button
                                  type="button"
                                  disabled={mutatingPolicy}
                                  onClick={() =>
                                    void handleActivateVersion(ver.id)
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-50 disabled:opacity-50"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Rollback / Activate
                                </button>
                              )}
                            </RoleGate>
                          </div>
                          <p className="mt-1 text-[11px] text-slate-500">
                            Created {formatDateTime(ver.createdAt)}
                          </p>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Rules inside selected version */}
              <div className="space-y-2.5 lg:col-span-8">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Rules in{' '}
                    {inspectedVersion
                      ? `Version v${inspectedVersion.versionNumber}`
                      : 'Selected Version'}{' '}
                    ({inspectedRules.length})
                  </h4>
                </div>

                {versionLoading ? (
                  <LoadingState compact label="Loading version rules…" />
                ) : inspectedRules.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                    No rules are attached to this policy version.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {inspectedRules.map((rule, index) => {
                      const entries = formatConditionEntries(rule.condition);
                      return (
                        <div
                          key={rule.id ?? index}
                          className="rounded-xl border border-slate-200 bg-white p-4"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="neutral" className="font-mono">
                                #{rule.position ?? index}
                              </Badge>
                              <Badge variant="info">{rule.ruleType}</Badge>
                              <PolicyEffectBadge effect={rule.effect} />
                            </div>
                            <StatusBadge
                              status={rule.enabled ? 'ACTIVE' : 'DISABLED'}
                            />
                          </div>

                          <div className="mt-3 rounded-lg bg-slate-50 p-3">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                              Match Conditions
                            </p>
                            {entries.length === 0 ? (
                              <p className="mt-1 text-xs text-slate-500">
                                Empty condition object
                              </p>
                            ) : (
                              <dl className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                {entries.map(([key, value]) => (
                                  <div
                                    key={key}
                                    className="rounded-md border border-slate-200/70 bg-white px-2.5 py-1.5"
                                  >
                                    <dt className="font-mono text-[10px] font-semibold uppercase text-slate-400">
                                      {key}
                                    </dt>
                                    <dd className="mt-0.5 break-words font-mono text-xs text-slate-800">
                                      {value}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Create Policy Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        size="xl"
        title={editing?'Edit policy · new version':'Create Versioned Privacy Policy'}
        subtitle="Define guardrail metadata and structured match rules compiled for local enforcement."
        footer={
          <>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="create-policy-form"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {creating ? 'Saving…' : editing ? 'Save version' : 'Create Policy'}
            </button>
          </>
        }
      >
        <form
          id="create-policy-form"
          onSubmit={(e) => void handleCreatePolicy(e)}
          className="space-y-5"
        >
          {createError && (
            <ErrorBanner
              title="Invalid policy configuration"
              message={createError}
              onDismiss={() => setCreateError(null)}
            />
          )}

          {/* Policy Metadata */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label
                htmlFor="policy-name"
                className="block text-xs font-semibold text-slate-700"
              >
                Policy Name
              </label>
              <input
                id="policy-name"
                type="text"
                required
                maxLength={120}
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                placeholder="e.g., Block Secret Environment File Reads"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="policy-description"
                className="block text-xs font-semibold text-slate-700"
              >
                Description
              </label>
              <textarea
                id="policy-description"
                rows={2}
                value={createDescription}
                onChange={(e) => setCreateDescription(e.target.value)}
                placeholder="Explain what AI tool behavior this policy governs and why."
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="policy-priority"
                className="block text-xs font-semibold text-slate-700"
              >
                Priority (higher evaluated first)
              </label>
              <input
                id="policy-priority"
                type="number"
                value={createPriority}
                onChange={(e) => setCreatePriority(Number(e.target.value))}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="policy-status"
                className="block text-xs font-semibold text-slate-700"
              >
                Initial Status
              </label>
              <select
                id="policy-status"
                value={createStatus}
                onChange={(e) => setCreateStatus(e.target.value as PolicyStatus)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="DISABLED">DISABLED</option>
              </select>
            </div>
          </div>

          <p className="text-sm">ACTIVE publishes immediately. DISABLED stops this policy, including its previous version. Priority: BLOCK › REQUIRE_APPROVAL › REDACT › WARN › ALLOW. Monitoring alone cannot prevent actions. Use synthetic patterns only, never real secrets or commands.</p>
          {/* Dynamic Rule Builder */}
          <div className="space-y-3 border-t border-slate-200 pt-4">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-xs font-semibold text-slate-900">
                  Policy Rules ({ruleDrafts.length})
                </h4>
                <p className="text-[11px] text-slate-500">
                  Separate multiple match values with commas (e.g.,{' '}
                  <code className="font-mono">.env*, *.pem</code>).
                </p>
              </div>
              <button
                type="button"
                onClick={handleAddRuleDraft}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Rule
              </button>
            </div>

            <div className="space-y-4">
              {ruleDrafts.map((draft, index) => (
                <div
                  key={draft.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-4"
                >
                  <div className="flex items-center justify-between gap-2 pb-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-slate-800">
                        Rule #{index + 1}
                      </span>
                      <PolicyEffectBadge effect={draft.effect} />
                    </div>
                    {ruleDrafts.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveRuleDraft(draft.id)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:text-rose-800"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                    <div>
                      <label
                        htmlFor={`rule-type-${draft.id}`}
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Rule Type
                      </label>
                      <select
                        id={`rule-type-${draft.id}`}
                        value={draft.ruleType}
                        onChange={(e) =>
                          updateRuleDraft(
                            draft.id,
                            'ruleType',
                            e.target.value as RuleType,
                          )
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      >
                        {RULE_TYPES.map((rt) => (
                          <option key={rt} value={rt}>
                            {rt}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor={`rule-effect-${draft.id}`}
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Effect
                      </label>
                      <select
                        id={`rule-effect-${draft.id}`}
                        value={draft.effect}
                        onChange={(e) =>
                          updateRuleDraft(
                            draft.id,
                            'effect',
                            e.target.value as RuleEffect,
                          )
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      >
                        {RULE_EFFECTS.map((ef) => (
                          <option key={ef} value={ef}>
                            {ef}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor={`rule-position-${draft.id}`}
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Position
                      </label>
                      <input
                        id={`rule-position-${draft.id}`}
                        type="number"
                        min={0}
                        value={draft.position}
                        onChange={(e) =>
                          updateRuleDraft(
                            draft.id,
                            'position',
                            Number(e.target.value),
                          )
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      />
                    </div>

                    <div className="flex items-end pb-1">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                        <input
                          type="checkbox"
                          checked={draft.enabled}
                          onChange={(e) =>
                            updateRuleDraft(
                              draft.id,
                              'enabled',
                              e.target.checked,
                            )
                          }
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        Rule Enabled
                      </label>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label
                        htmlFor={`rule-sensitive-${draft.id}`}
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Sensitive Types / Categories
                      </label>
                      <input
                        id={`rule-sensitive-${draft.id}`}
                        type="text"
                        value={draft.sensitiveTypes}
                        onChange={(e) =>
                          updateRuleDraft(
                            draft.id,
                            'sensitiveTypes',
                            e.target.value,
                          )
                        }
                        placeholder="SENSITIVE_FILE, DANGEROUS_COMMAND, ENV_FILE"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`rule-events-${draft.id}`}
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Event Types
                      </label>
                      <input
                        id={`rule-events-${draft.id}`}
                        type="text"
                        value={draft.eventTypes}
                        onChange={(e) =>
                          updateRuleDraft(
                            draft.id,
                            'eventTypes',
                            e.target.value,
                          )
                        }
                        placeholder="file.read, tool.command.started, network.request"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <RuleScope devices={devices} scope={draft.scope} onChange={scope=>updateRuleDraft(draft.id,'scope',scope)} />
                      <label className="text-sm">Action names (where observed)
                        <input className="block w-full rounded border p-2" value={draft.tools} onChange={e=>updateRuleDraft(draft.id,'tools',e.target.value)} placeholder="Read, Edit, Bash" />
                      </label>
                    </div>
                    <div>
                      <label
                        htmlFor={`rule-files-${draft.id}`}
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        File Patterns
                      </label>
                      <input
                        id={`rule-files-${draft.id}`}
                        type="text"
                        value={draft.filePatterns}
                        onChange={(e) =>
                          updateRuleDraft(
                            draft.id,
                            'filePatterns',
                            e.target.value,
                          )
                        }
                        placeholder=".env*, *.pem, id_rsa, credentials.json"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`rule-commands-${draft.id}`}
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Command Patterns
                      </label>
                      <input
                        id={`rule-commands-${draft.id}`}
                        type="text"
                        value={draft.commandPatterns}
                        onChange={(e) =>
                          updateRuleDraft(
                            draft.id,
                            'commandPatterns',
                            e.target.value,
                          )
                        }
                        placeholder="rm -rf, chmod 777, curl | sh"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export default PoliciesPage;
