import { InvitationManager, AccountAccess } from '../components/AccountActions';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  Eye,
  FileDown,
  KeyRound,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  UserCog,
  UserPlus,
  Users,
  XCircle,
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
  RoleBadge,
  RoleGate,
  StatusBadge,
  TableSkeleton,
} from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useWorkspace } from '../context/WorkspaceContext';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime, formatNumber } from '../lib/format';
import {
  ROLES,
  getRoleDescription,
  hasPermission,
  type Permission,
} from '../lib/rbac';
import type {
  CreateDeletionRequest,
  CreateExportRequest,
  DeletionRequest,
  DeletionVerificationResponse,
  ExportFormat,
  ExportJob,
  RetentionEntityType,
  RetentionPreviewResponse,
  RetentionRunResponse,
  RetentionSetting,
  Role,
  RuleEffect,
  WorkspaceMember,
} from '../types/api';

type SettingsTab =
  | 'members'
  | 'privacy-modes'
  | 'retention'
  | 'exports-deletions'
  | 'account';

interface TabConfig {
  id: SettingsTab;
  label: string;
  icon: typeof Users;
}

const SETTINGS_TABS: readonly TabConfig[] = [
  { id: 'members', label: 'Members & RBAC', icon: Users },
  { id: 'privacy-modes', label: 'Privacy Modes & Agent', icon: Shield },
  { id: 'retention', label: 'Retention Policies', icon: Database },
  { id: 'exports-deletions', label: 'Exports & Deletions', icon: FileDown },
  { id: 'account', label: 'Account & Workspace', icon: UserCog },
];

const RBAC_MATRIX_ROWS: readonly {
  label: string;
  permission: Permission;
}[] = [
  { label: 'View dashboard, events, alerts, policies & devices', permission: 'dashboard:view' },
  { label: 'Run synthetic policy simulations & single-policy tests', permission: 'policies:simulate' },
  { label: 'Triage alerts (Acknowledge / Resolve)', permission: 'alerts:triage' },
  { label: 'Assign, reopen & create alerts', permission: 'alerts:manage' },
  { label: 'Create, toggle, version & delete policies', permission: 'policies:manage' },
  { label: 'Enroll / revoke devices & manage integrations', permission: 'devices:manage' },
  { label: 'Inspect administrative audit logs', permission: 'audit:view' },
  { label: 'Manage members & assign workspace roles', permission: 'members:manage' },
  { label: 'Configure retention, run purges, exports & deletions', permission: 'retention:manage' },
  { label: 'Rename & update workspace metadata', permission: 'workspace:update' },
  { label: 'Delete workspace (Danger Zone)', permission: 'workspace:delete' },
];

type PrivacyModeId = 'strict-local' | 'balanced' | 'observe-only';

interface PrivacyModeDoc {
  id: PrivacyModeId;
  title: string;
  tagline: string;
  badge: string;
  badgeVariant: 'danger' | 'indigo' | 'warning';
  defaultEffects: RuleEffect[];
  behavior: string[];
  cautions: string[];
  agentSnippet: string;
}

const PRIVACY_MODES: readonly PrivacyModeDoc[] = [
  {
    id: 'strict-local',
    title: 'Strict local',
    tagline: 'Fail-closed pre-tool enforcement with zero raw payload egress.',
    badge: 'Maximum Protection',
    badgeVariant: 'danger',
    defaultEffects: ['BLOCK', 'REDACT', 'REQUIRE_APPROVAL'],
    behavior: [
      'Evaluates compiled workspace policies locally on 127.0.0.1 before any AI tool reads protected files or executes shell commands.',
      'Blocks access to .env files, SSH keys, credential vaults, and high-risk destructive commands fail-closed.',
      'Transmits only sanitized metadata classifications (pathClass, risk categories, hashes) to the control plane — never raw prompts, file contents, or secrets.',
      'When policy cache verification fails or expires offline, falls back to blocking sensitive tool actions.',
    ],
    cautions: [
      'May interrupt legitimate debugging or DevOps scripts until explicit allow/approval rules are published.',
      'Ensure developers know how to request a policy version update instead of bypassing local hooks.',
    ],
    agentSnippet:
      'PRIVACY_MODE=strict-local\nLOCAL_WEBHOOK_HOST=127.0.0.1\nFAIL_CLOSED=true',
  },
  {
    id: 'balanced',
    title: 'Balanced',
    tagline: 'Blocks high-confidence secrets while warning on medium-risk patterns.',
    badge: 'Recommended Default',
    badgeVariant: 'indigo',
    defaultEffects: ['BLOCK', 'REDACT', 'WARN', 'ALLOW'],
    behavior: [
      'Actively blocks confirmed secret file access (.env*, private keys) and critical destructive shell commands.',
      'Applies local redaction and emits WARN notifications for moderate-risk outbound API calls or ambiguous patterns.',
      'Preserves zero-secret telemetry: only structured metadata and risk scores are synced to your workspace.',
    ],
    cautions: [
      'Medium-risk actions allowed with WARN still execute unless upgraded to REQUIRE_APPROVAL or BLOCK.',
      'Periodically review Alerts & Audit Logs to promote recurring WARN patterns into strict rules.',
    ],
    agentSnippet:
      'PRIVACY_MODE=balanced\nLOCAL_WEBHOOK_HOST=127.0.0.1\nFAIL_CLOSED=true',
  },
  {
    id: 'observe-only',
    title: 'Observe-only',
    tagline: 'Passive metadata visibility and risk scoring without blocking tools.',
    badge: 'Rollout & Audit',
    badgeVariant: 'warning',
    defaultEffects: ['ALLOW', 'WARN'],
    behavior: [
      'Logs sanitized AI tool activity, risk classifications, and simulated policy matches without interrupting developer sessions.',
      'Ideal for initial team onboarding, baseline risk discovery, and tuning policy rules via the Simulator before enabling enforcement.',
      'Maintains strict metadata-only telemetry sanitization — raw credentials and source code are still never uploaded.',
    ],
    cautions: [
      'Does NOT stop secret exfiltration or destructive commands in real time.',
      'Treat Observe-only as a temporary staging posture; graduate production workstations to Balanced or Strict local.',
    ],
    agentSnippet:
      'PRIVACY_MODE=observe-only\nLOCAL_WEBHOOK_HOST=127.0.0.1\nFAIL_CLOSED=false',
  },
];

const WEBHOOK_TOKEN_COMMAND =
  'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"';

const RETENTION_ENTITY_TYPES: readonly RetentionEntityType[] = [
  'EVENT',
  'ALERT',
  'FINDING',
  'RISK_FINDING',
  'POLICY_DECISION',
  'EXPORT_JOB',
  'REPORT_RUN',
];

function getMemberTargetUserId(member: WorkspaceMember): number {
  return member.user?.id ?? member.userId ?? member.id;
}

function toIsoDate(value: string): string | undefined {
  if (!value.trim()) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

export function SettingsPage() {
  const { user, refreshUser, clearLocalSession } = useAuth();
  const {
    activeWorkspace,
    activeWorkspaceId,
    activeRole,
    refreshWorkspaces,
  } = useWorkspace();

  const canManageMembers = hasPermission(activeRole, 'members:manage');
  const canViewRetention =
    activeRole === 'OWNER' || activeRole === 'ADMIN' || activeRole === 'MEMBER';
  const canManageRetention = hasPermission(activeRole, 'retention:manage');
  const canManageExports = hasPermission(activeRole, 'exports:manage');
  const canManageDeletions = hasPermission(activeRole, 'deletions:manage');
  const canUpdateWorkspace = hasPermission(activeRole, 'workspace:update');
  const canDeleteWorkspace = hasPermission(activeRole, 'workspace:delete');

  const [activeTab, setActiveTab] = useState<SettingsTab>(activeWorkspaceId ? 'members' : 'account');
  const [globalFeedback, setGlobalFeedback] = useState<string | null>(null);

  /* -------------------- Tab 1: Members & RBAC State -------------------- */
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [addMemberUserId, setAddMemberUserId] = useState('');
  const [addMemberRole, setAddMemberRole] = useState<Role>('MEMBER');
  const [addingMember, setAddingMember] = useState(false);
  const [roleDrafts, setRoleDrafts] = useState<Record<number, Role>>({});
  const [memberActionId, setMemberActionId] = useState<number | null>(null);
  const [removeTarget, setRemoveTarget] = useState<WorkspaceMember | null>(null);

  /* ---------------- Tab 2: Privacy Modes & Agent State ----------------- */
  const [selectedMode, setSelectedMode] = useState<PrivacyModeId>('balanced');
  const [copiedCommand, setCopiedCommand] = useState(false);

  /* ------------------- Tab 3: Retention Policies State ----------------- */
  const [retentionSettings, setRetentionSettings] = useState<RetentionSetting[]>(
    [],
  );
  const [retentionLoading, setRetentionLoading] = useState(false);
  const [retentionError, setRetentionError] = useState<string | null>(null);
  const [newRetentionType, setNewRetentionType] =
    useState<RetentionEntityType>('EVENT');
  const [newRetentionDays, setNewRetentionDays] = useState<number>(30);
  const [newRetentionEnabled, setNewRetentionEnabled] = useState<boolean>(true);
  const [creatingRetention, setCreatingRetention] = useState(false);
  const [previewEntityType, setPreviewEntityType] =
    useState<RetentionEntityType>('EVENT');
  const [previewDays, setPreviewDays] = useState<number>(30);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewResult, setPreviewResult] =
    useState<RetentionPreviewResponse | null>(null);
  const [runConfirmOpen, setRunConfirmOpen] = useState(false);
  const [runningRetention, setRunningRetention] = useState(false);
  const [runResult, setRunResult] = useState<RetentionRunResponse | null>(null);

  /* --------------- Tab 4: Exports & Deletions State -------------------- */
  const [exportsList, setExportsList] = useState<ExportJob[]>([]);
  const [deletionsList, setDeletionsList] = useState<DeletionRequest[]>([]);
  const [dataOpsLoading, setDataOpsLoading] = useState(false);
  const [dataOpsError, setDataOpsError] = useState<string | null>(null);

  const [exportFormat, setExportFormat] = useState<ExportFormat>('JSON');
  const [exportFrom, setExportFrom] = useState('');
  const [exportTo, setExportTo] = useState('');
  const [exportEventCode, setExportEventCode] = useState('');
  const [creatingExport, setCreatingExport] = useState(false);
  const [downloadingExportId, setDownloadingExportId] = useState<number | null>(
    null,
  );

  const [deletionFrom, setDeletionFrom] = useState('');
  const [deletionTo, setDeletionTo] = useState('');
  const [deletionEventCode, setDeletionEventCode] = useState('');
  const [creatingDeletion, setCreatingDeletion] = useState(false);
  const [verificationModal, setVerificationModal] = useState<{
    request: DeletionRequest;
    data: DeletionVerificationResponse | null;
    loading: boolean;
    error: string | null;
  } | null>(null);

  /* ------------------ Tab 5: Account & Workspace State ----------------- */
  const [profileDisplayName, setProfileDisplayName] = useState(
    user?.displayName ?? '',
  );
  const [profileUsername, setProfileUsername] = useState(user?.username ?? '');
  const [profileEmail, setProfileEmail] = useState(user?.email ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [workspaceNameInput, setWorkspaceNameInput] = useState(
    activeWorkspace?.name ?? '',
  );
  const [savingWorkspace, setSavingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [deleteWsOpen, setDeleteWsOpen] = useState(false);
  const [deleteWsConfirmText, setDeleteWsConfirmText] = useState('');
  const [deletingWs, setDeletingWs] = useState(false);
  const [deleteWsError, setDeleteWsError] = useState<string | null>(null);

  // Sync user & workspace form defaults when context updates
  useEffect(() => {
    setProfileDisplayName(user?.displayName ?? '');
    setProfileUsername(user?.username ?? '');
    setProfileEmail(user?.email ?? '');
  }, [user?.displayName, user?.username, user?.email]);

  useEffect(() => {
    setWorkspaceNameInput(activeWorkspace?.name ?? '');
  }, [activeWorkspace?.id, activeWorkspace?.name]);

  /* -------------------------- Data Loaders ----------------------------- */
  const loadMembers = useCallback(async () => {
    if (!activeWorkspaceId || !canManageMembers) {
      setMembers([]);
      return;
    }
    setMembersLoading(true);
    setMembersError(null);
    try {
      const list = await apiClient.members.list(activeWorkspaceId);
      const normalized = Array.isArray(list) ? list : [];
      setMembers(normalized);
      const drafts: Record<number, Role> = {};
      for (const m of normalized) {
        drafts[getMemberTargetUserId(m)] = m.role;
      }
      setRoleDrafts(drafts);
    } catch (err) {
      setMembersError(
        getApiErrorMessage(err, 'Failed to load workspace members'),
      );
    } finally {
      setMembersLoading(false);
    }
  }, [activeWorkspaceId, canManageMembers]);

  const loadRetention = useCallback(async () => {
    if (!activeWorkspaceId || !canViewRetention) {
      setRetentionSettings([]);
      return;
    }
    setRetentionLoading(true);
    setRetentionError(null);
    try {
      const list = await apiClient.retention.list(activeWorkspaceId);
      setRetentionSettings(Array.isArray(list) ? list : []);
    } catch (err) {
      setRetentionError(
        getApiErrorMessage(err, 'Failed to load retention settings'),
      );
    } finally {
      setRetentionLoading(false);
    }
  }, [activeWorkspaceId, canViewRetention]);

  const loadExportsAndDeletions = useCallback(async () => {
    if (!activeWorkspaceId || (!canManageExports && !canManageDeletions)) {
      setExportsList([]);
      setDeletionsList([]);
      return;
    }
    setDataOpsLoading(true);
    setDataOpsError(null);
    try {
      const [expRes, delRes] = await Promise.all([
        canManageExports
          ? apiClient.exports.list(activeWorkspaceId)
          : Promise.resolve([]),
        canManageDeletions
          ? apiClient.deletions.list(activeWorkspaceId)
          : Promise.resolve([]),
      ]);
      setExportsList(Array.isArray(expRes) ? expRes : []);
      setDeletionsList(Array.isArray(delRes) ? delRes : []);
    } catch (err) {
      setDataOpsError(
        getApiErrorMessage(err, 'Failed to load exports and deletion requests'),
      );
    } finally {
      setDataOpsLoading(false);
    }
  }, [activeWorkspaceId, canManageExports, canManageDeletions]);

  useEffect(() => {
    if (activeTab === 'members') {
      void loadMembers();
    } else if (activeTab === 'retention') {
      void loadRetention();
    } else if (activeTab === 'exports-deletions') {
      void loadExportsAndDeletions();
    }
  }, [activeTab, loadMembers, loadRetention, loadExportsAndDeletions]);

  /* ----------------------- Tab 1 Handlers ------------------------------ */
  const handleAddMember = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !canManageMembers) return;

    const parsedUserId = Number(addMemberUserId.trim());
    if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) {
      setMembersError('User ID must be a positive integer.');
      return;
    }

    setAddingMember(true);
    setMembersError(null);
    try {
      await apiClient.members.add(activeWorkspaceId, {
        userId: parsedUserId,
        role: addMemberRole,
      });
      setAddMemberUserId('');
      setGlobalFeedback(`Added user #${parsedUserId} as ${addMemberRole}.`);
      await loadMembers();
    } catch (err) {
      setMembersError(getApiErrorMessage(err, 'Failed to add member'));
    } finally {
      setAddingMember(false);
    }
  };

  const handleChangeMemberRole = async (member: WorkspaceMember) => {
    if (!activeWorkspaceId || !canManageMembers) return;
    const targetUserId = getMemberTargetUserId(member);
    const nextRole = roleDrafts[targetUserId];
    if (!nextRole || nextRole === member.role) return;

    setMemberActionId(targetUserId);
    setMembersError(null);
    try {
      await apiClient.members.updateRole(activeWorkspaceId, targetUserId, {
        role: nextRole,
      });
      setGlobalFeedback(
        `Updated role for ${member.user?.displayName ?? `User #${targetUserId}`} to ${nextRole}.`,
      );
      await loadMembers();
    } catch (err) {
      setMembersError(getApiErrorMessage(err, 'Failed to update member role'));
    } finally {
      setMemberActionId(null);
    }
  };

  const handleConfirmRemoveMember = async () => {
    if (!activeWorkspaceId || !removeTarget || !canManageMembers) return;
    const targetUserId = getMemberTargetUserId(removeTarget);
    setMemberActionId(targetUserId);
    setMembersError(null);
    try {
      await apiClient.members.remove(activeWorkspaceId, targetUserId);
      setGlobalFeedback(
        `Removed ${removeTarget.user?.displayName ?? `User #${targetUserId}`} from workspace.`,
      );
      setRemoveTarget(null);
      await loadMembers();
    } catch (err) {
      setMembersError(getApiErrorMessage(err, 'Failed to remove member'));
    } finally {
      setMemberActionId(null);
    }
  };

  /* ----------------------- Tab 2 Handlers ------------------------------ */
  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(WEBHOOK_TOKEN_COMMAND);
      setCopiedCommand(true);
      window.setTimeout(() => setCopiedCommand(false), 2000);
    } catch {
      setGlobalFeedback(
        'Clipboard access was blocked by the browser. Copy the command manually from the box.',
      );
    }
  };

  /* ----------------------- Tab 3 Handlers ------------------------------ */
  const handleCreateRetention = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !canManageRetention) return;
    if (!Number.isInteger(newRetentionDays) || newRetentionDays < 1) {
      setRetentionError('Retention days must be a whole number of at least 1.');
      return;
    }

    setCreatingRetention(true);
    setRetentionError(null);
    try {
      await apiClient.retention.create(activeWorkspaceId, {
        entityType: newRetentionType,
        retentionDays: newRetentionDays,
        enabled: newRetentionEnabled,
      });
      setGlobalFeedback(
        `Created ${newRetentionDays}-day retention policy for ${newRetentionType}.`,
      );
      await loadRetention();
    } catch (err) {
      setRetentionError(
        getApiErrorMessage(err, 'Failed to create retention setting'),
      );
    } finally {
      setCreatingRetention(false);
    }
  };

  const handleToggleRetention = async (setting: RetentionSetting) => {
    if (!activeWorkspaceId || !canManageRetention) return;
    setRetentionError(null);
    try {
      await apiClient.retention.update(activeWorkspaceId, setting.id, {
        enabled: !setting.enabled,
      });
      setGlobalFeedback(
        `${setting.entityType} retention ${setting.enabled ? 'disabled' : 'enabled'}.`,
      );
      await loadRetention();
    } catch (err) {
      setRetentionError(
        getApiErrorMessage(err, 'Failed to update retention setting'),
      );
    }
  };

  const handleDeleteRetention = async (setting: RetentionSetting) => {
    if (!activeWorkspaceId || !canManageRetention) return;
    setRetentionError(null);
    try {
      await apiClient.retention.delete(activeWorkspaceId, setting.id);
      setGlobalFeedback(`Deleted retention policy for ${setting.entityType}.`);
      await loadRetention();
    } catch (err) {
      setRetentionError(
        getApiErrorMessage(err, 'Failed to delete retention setting'),
      );
    }
  };

  const handleRunPreview = async (
    entityType: RetentionEntityType,
    retentionDays: number,
  ) => {
    if (!activeWorkspaceId || !canManageRetention) return;
    setPreviewEntityType(entityType);
    setPreviewDays(retentionDays);
    setPreviewLoading(true);
    setRetentionError(null);
    try {
      const res = await apiClient.retention.preview(activeWorkspaceId, {
        entityType,
        retentionDays,
      });
      setPreviewResult(res);
    } catch (err) {
      setRetentionError(
        getApiErrorMessage(err, 'Failed to generate retention dry-run preview'),
      );
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleConfirmRunRetention = async () => {
    if (!activeWorkspaceId || !canManageRetention) return;
    setRunningRetention(true);
    setRetentionError(null);
    try {
      const res = await apiClient.retention.run(activeWorkspaceId);
      setRunResult(res);
      setRunConfirmOpen(false);
      setGlobalFeedback('Retention execution completed.');
    } catch (err) {
      setRetentionError(
        getApiErrorMessage(err, 'Failed to execute retention job'),
      );
      setRunConfirmOpen(false);
    } finally {
      setRunningRetention(false);
    }
  };

  /* ----------------------- Tab 4 Handlers ------------------------------ */
  const handleCreateExport = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !canManageExports) return;

    const payload: CreateExportRequest = {
      format: exportFormat,
      ...(exportFrom ? { from: toIsoDate(exportFrom) } : {}),
      ...(exportTo ? { to: toIsoDate(exportTo) } : {}),
      ...(exportEventCode.trim()
        ? { eventTypeCode: exportEventCode.trim() }
        : {}),
    };

    setCreatingExport(true);
    setDataOpsError(null);
    try {
      const job = await apiClient.exports.create(activeWorkspaceId, payload);
      setExportEventCode('');
      setGlobalFeedback(`Created ${job.format} export job #${job.id}.`);
      await loadExportsAndDeletions();
    } catch (err) {
      setDataOpsError(getApiErrorMessage(err, 'Failed to create export job'));
    } finally {
      setCreatingExport(false);
    }
  };

  const handleDownloadExport = async (job: ExportJob) => {
    if (!activeWorkspaceId || !canManageExports) return;
    setDownloadingExportId(job.id);
    setDataOpsError(null);
    try {
      const blob = await apiClient.exports.download(activeWorkspaceId, job.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `workspace-${activeWorkspaceId}-export-${job.id}.${job.format.toLowerCase()}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      setDataOpsError(getApiErrorMessage(err, 'Failed to download export file'));
    } finally {
      setDownloadingExportId(null);
    }
  };

  const handleCancelExport = async (job: ExportJob) => {
    if (!activeWorkspaceId || !canManageExports) return;
    setDataOpsError(null);
    try {
      await apiClient.exports.cancel(activeWorkspaceId, job.id);
      setGlobalFeedback(`Export job #${job.id} cancelled.`);
      await loadExportsAndDeletions();
    } catch (err) {
      setDataOpsError(getApiErrorMessage(err, 'Failed to cancel export job'));
    }
  };

  const handleCreateDeletion = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !canManageDeletions) return;

    const payload: CreateDeletionRequest = {
      ...(deletionFrom ? { from: toIsoDate(deletionFrom) } : {}),
      ...(deletionTo ? { to: toIsoDate(deletionTo) } : {}),
      ...(deletionEventCode.trim()
        ? { eventTypeCode: deletionEventCode.trim() }
        : {}),
    };

    setCreatingDeletion(true);
    setDataOpsError(null);
    try {
      const req = await apiClient.deletions.create(activeWorkspaceId, payload);
      setDeletionEventCode('');
      setGlobalFeedback(`Submitted deletion request #${req.id}.`);
      await loadExportsAndDeletions();
    } catch (err) {
      setDataOpsError(
        getApiErrorMessage(err, 'Failed to create deletion request'),
      );
    } finally {
      setCreatingDeletion(false);
    }
  };

  const handleCancelDeletion = async (req: DeletionRequest) => {
    if (!activeWorkspaceId || !canManageDeletions) return;
    setDataOpsError(null);
    try {
      await apiClient.deletions.cancel(activeWorkspaceId, req.id);
      setGlobalFeedback(`Deletion request #${req.id} cancelled.`);
      await loadExportsAndDeletions();
    } catch (err) {
      setDataOpsError(
        getApiErrorMessage(err, 'Failed to cancel deletion request'),
      );
    }
  };

  const handleInspectVerification = async (req: DeletionRequest) => {
    if (!activeWorkspaceId || !canManageDeletions) return;
    setVerificationModal({
      request: req,
      data: null,
      loading: true,
      error: null,
    });
    try {
      const data = await apiClient.deletions.verification(
        activeWorkspaceId,
        req.id,
      );
      setVerificationModal({
        request: req,
        data,
        loading: false,
        error: null,
      });
    } catch (err) {
      setVerificationModal({
        request: req,
        data: null,
        loading: false,
        error: getApiErrorMessage(
          err,
          'Failed to load deletion verification record',
        ),
      });
    }
  };

  /* ----------------------- Tab 5 Handlers ------------------------------ */
  const handleUpdateProfile = async (event: FormEvent) => {
    event.preventDefault();
    setSavingProfile(true);
    setProfileError(null);
    try {
      await apiClient.auth.updateProfile({
        displayName: profileDisplayName.trim(),
        username: profileUsername.trim(),
        email: profileEmail.trim(),
      });
      await refreshUser();
      setGlobalFeedback('Profile details updated successfully.');
    } catch (err) {
      setProfileError(getApiErrorMessage(err, 'Failed to update profile'));
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    setPasswordError(null);

    if (!currentPassword || !newPassword) {
      setPasswordError('Current password and new password are required.');
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New password confirmation does not match.');
      return;
    }

    setSavingPassword(true);
    try {
      await apiClient.auth.changePassword({
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      clearLocalSession();
    } catch (err) {
      setPasswordError(getApiErrorMessage(err, 'Failed to change password'));
    } finally {
      setSavingPassword(false);
    }
  };

  const handleRenameWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !canUpdateWorkspace) return;
    const trimmed = workspaceNameInput.trim();
    if (!trimmed) {
      setWorkspaceError('Workspace name cannot be empty.');
      return;
    }

    setSavingWorkspace(true);
    setWorkspaceError(null);
    try {
      await apiClient.workspaces.update(activeWorkspaceId, { name: trimmed });
      await refreshWorkspaces(activeWorkspaceId);
      setGlobalFeedback(`Workspace renamed to "${trimmed}".`);
    } catch (err) {
      setWorkspaceError(getApiErrorMessage(err, 'Failed to rename workspace'));
    } finally {
      setSavingWorkspace(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!activeWorkspaceId || !activeWorkspace || !canDeleteWorkspace) return;
    if (deleteWsConfirmText.trim() !== activeWorkspace.name) {
      setDeleteWsError(
        `Please type "${activeWorkspace.name}" exactly to confirm deletion.`,
      );
      return;
    }

    setDeletingWs(true);
    setDeleteWsError(null);
    try {
      await apiClient.workspaces.delete(activeWorkspaceId);
      setDeleteWsOpen(false);
      setDeleteWsConfirmText('');
      setGlobalFeedback(`Workspace "${activeWorkspace.name}" deleted.`);
      await refreshWorkspaces();
    } catch (err) {
      setDeleteWsError(getApiErrorMessage(err, 'Failed to delete workspace'));
    } finally {
      setDeletingWs(false);
    }
  };

  const activePrivacyMode =
    PRIVACY_MODES.find((m) => m.id === selectedMode) ?? PRIVACY_MODES[1];

  return (
    <div className="space-y-5">
      <ReadOnlyNotice />

      {globalFeedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span className="font-medium">{globalFeedback}</span>
          </div>
          <button
            type="button"
            onClick={() => setGlobalFeedback(null)}
            className="text-xs font-medium text-emerald-700 hover:text-emerald-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 5-Tab Bar */}
      <div className="overflow-x-auto rounded-xl border border-slate-200/90 bg-white p-1.5 shadow-xs">
        <div
          role="tablist"
          aria-label="Settings and governance sections"
          className="flex min-w-max items-center gap-1"
        >
          {SETTINGS_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                  selected
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ================= TAB 1: MEMBERS & RBAC ================= */}
      {activeTab === 'members' && (
        <div className="space-y-5">
          {canManageMembers && activeWorkspaceId && <InvitationManager key={activeWorkspaceId} workspaceId={activeWorkspaceId} />}
          {membersError && (
            <ErrorBanner
              title="Member management error"
              message={membersError}
              onRetry={() => void loadMembers()}
              onDismiss={() => setMembersError(null)}
            />
          )}

          <RoleGate permission="members:manage">
            <Card>
              <CardHeader
                title="Add Workspace Member"
                subtitle="Grant an existing user ID scoped RBAC permissions inside this workspace."
              />
              <CardContent>
                <form
                  onSubmit={(e) => void handleAddMember(e)}
                  className="flex flex-wrap items-end gap-3"
                >
                  <div className="min-w-[180px] flex-1">
                    <label
                      htmlFor="add-member-user-id"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      User ID
                    </label>
                    <input
                      id="add-member-user-id"
                      type="number"
                      min={1}
                      required
                      value={addMemberUserId}
                      onChange={(e) => setAddMemberUserId(e.target.value)}
                      placeholder="Numeric User ID (e.g., 42)"
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>
                  <div className="w-44">
                    <label
                      htmlFor="add-member-role"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Assigned Role
                    </label>
                    <select
                      id="add-member-role"
                      value={addMemberRole}
                      onChange={(e) => setAddMemberRole(e.target.value as Role)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                    >
                      {ROLES.filter(r=>r!=='OWNER').map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={addingMember || !activeWorkspaceId}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    {addingMember ? 'Adding…' : 'Add Member'}
                  </button>
                </form>
              </CardContent>
            </Card>
          </RoleGate>

          {canManageMembers && (
          <Card>
            <CardHeader
              title={`Workspace Members (${members.length})`}
              subtitle={
                activeWorkspace
                  ? `Active memberships and least-privilege roles for ${activeWorkspace.name}`
                  : 'Select a workspace to inspect members'
              }
              action={
                <button
                  type="button"
                  onClick={() => void loadMembers()}
                  disabled={membersLoading || !activeWorkspaceId}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${membersLoading ? 'animate-spin' : ''}`}
                  />
                  Refresh
                </button>
              }
            />
            <CardContent className="p-0">
              {membersLoading && members.length === 0 ? (
                <div className="p-5">
                  <TableSkeleton rows={4} />
                </div>
              ) : members.length === 0 ? (
                <div className="p-5">
                  <EmptyState
                    icon={<Users className="h-5 w-5" />}
                    title="No workspace members found"
                    description="Add team members by user ID to collaborate with scoped RBAC controls."
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-200/80 text-left text-xs">
                    <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <tr>
                        <th scope="col" className="px-5 py-3">
                          Member
                        </th>
                        <th scope="col" className="px-4 py-3">
                          Email
                        </th>
                        <th scope="col" className="px-4 py-3">
                          Current Role
                        </th>
                        <th scope="col" className="px-4 py-3">
                          Joined
                        </th>
                        {canManageMembers && (
                          <th scope="col" className="px-5 py-3 text-right">
                            Manage
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {members.map((member) => {
                        const targetUserId = getMemberTargetUserId(member);
                        const draftRole = roleDrafts[targetUserId] ?? member.role;
                        const isSelf = user?.id === targetUserId;
                        const busy = memberActionId === targetUserId;

                        return (
                          <tr
                            key={`${member.id}-${targetUserId}`}
                            className="hover:bg-slate-50/80"
                          >
                            <td className="px-5 py-3.5">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-slate-900">
                                  {member.user?.displayName ||
                                    member.user?.username ||
                                    `User #${targetUserId}`}
                                </span>
                                {isSelf && <Badge variant="info">You</Badge>}
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                                @{member.user?.username ?? 'user'} · ID #
                                {targetUserId}
                              </p>
                            </td>
                            <td className="px-4 py-3.5 text-slate-600">
                              {member.user?.email || '—'}
                            </td>
                            <td className="px-4 py-3.5 whitespace-nowrap">
                              <RoleBadge role={member.role} />
                            </td>
                            <td className="px-4 py-3.5 whitespace-nowrap text-slate-500">
                              {formatDateTime(member.joinedAt ?? member.createdAt)}
                            </td>
                            {canManageMembers && (
                              <td className="px-5 py-3.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <select
                                    aria-label={`Change role for ${member.user?.displayName ?? `User #${targetUserId}`}`}
                                    disabled={busy || member.role === 'OWNER'}
                                    value={draftRole}
                                    onChange={(e) =>
                                      setRoleDrafts((prev) => ({
                                        ...prev,
                                        [targetUserId]: e.target.value as Role,
                                      }))
                                    }
                                    className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800"
                                  >
                                    {ROLES.filter(r=>r!=='OWNER'||member.role==='OWNER').map((r) => (
                                      <option key={r} value={r}>
                                        {r}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    disabled={busy || member.role === 'OWNER' || draftRole === member.role}
                                    onClick={() =>
                                      void handleChangeMemberRole(member)
                                    }
                                    className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-40"
                                  >
                                    Save Role
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy || isSelf || member.role === 'OWNER'}
                                    onClick={() => setRemoveTarget(member)}
                                    title={
                                      isSelf
                                        ? 'You cannot remove yourself from this view'
                                        : 'Remove member from workspace'
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-40"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    Remove
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
          )}

          {/* 4-Role RBAC Permission Matrix */}
          <Card>
            <CardHeader
              title="4-Role RBAC Permission Matrix"
              subtitle="Workspace permissions are enforced server-side on every API route; UI gating mirrors these roles fail-closed."
            />
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {ROLES.map((role) => (
                  <div
                    key={role}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
                  >
                    <RoleBadge role={role} size="md" />
                    <p className="mt-2 text-xs leading-relaxed text-slate-600">
                      {getRoleDescription(role)}
                    </p>
                  </div>
                ))}
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th scope="col" className="px-4 py-2.5">
                        Capability
                      </th>
                      {ROLES.map((role) => (
                        <th
                          key={role}
                          scope="col"
                          className="px-3 py-2.5 text-center"
                        >
                          {role}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {RBAC_MATRIX_ROWS.map((row) => (
                      <tr key={row.permission}>
                        <td className="px-4 py-2.5 font-medium text-slate-800">
                          {row.label}
                        </td>
                        {ROLES.map((role) => {
                          const allowed = hasPermission(role, row.permission);
                          return (
                            <td
                              key={role}
                              className="px-3 py-2.5 text-center"
                            >
                              {allowed ? (
                                <span
                                  aria-label={`${role} allowed`}
                                  className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-emerald-50 text-emerald-600"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </span>
                              ) : (
                                <span
                                  aria-label={`${role} denied`}
                                  className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-100 text-slate-400"
                                >
                                  —
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* ================= TAB 2: PRIVACY MODES & LOCAL AGENT ================= */}
      {activeTab === 'privacy-modes' && (
        <div className="space-y-5">
          <Card>
            <CardHeader
              title="Local Agent Privacy & Enforcement Modes (Section 19.3)"
              subtitle="Select a mode card below to compare enforcement behavior, default decisions, and operational cautions."
            />
            <CardContent className="space-y-5">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                {PRIVACY_MODES.map((mode) => {
                  const selected = selectedMode === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setSelectedMode(mode.id)}
                      className={`flex flex-col justify-between rounded-xl border p-4 text-left transition-all ${
                        selected
                          ? 'border-indigo-400 bg-indigo-50/50 ring-1 ring-indigo-300'
                          : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/80'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-sm font-semibold text-slate-900">
                            {mode.title}
                          </h3>
                          <Badge variant={mode.badgeVariant}>
                            {mode.badge}
                          </Badge>
                        </div>
                        <p className="mt-2 text-xs leading-relaxed text-slate-600">
                          {mode.tagline}
                        </p>
                      </div>
                      <div className="mt-4 flex flex-wrap gap-1.5 border-t border-slate-100 pt-3">
                        {mode.defaultEffects.map((effect) => (
                          <PolicyEffectBadge key={effect} effect={effect} />
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Active Mode Details */}
              <div className="grid grid-cols-1 gap-5 rounded-xl border border-slate-200 bg-slate-50/70 p-5 lg:grid-cols-12">
                <div className="space-y-3 lg:col-span-7">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-indigo-600" />
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-800">
                      {activePrivacyMode.title} — Behavior &amp; Guarantees
                    </h4>
                  </div>
                  <ul className="space-y-2 text-xs leading-relaxed text-slate-700">
                    {activePrivacyMode.behavior.map((item) => (
                      <li key={item} className="flex items-start gap-2">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="rounded-xl border border-amber-200 bg-amber-50/90 p-3.5">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-950">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-700" />
                      Operational Cautions
                    </p>
                    <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-amber-900">
                      {activePrivacyMode.cautions.map((caution) => (
                        <li key={caution}>{caution}</li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div className="space-y-2 lg:col-span-5">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                    Reference Local Agent Posture Config
                  </p>
                  <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-emerald-300">
                    {activePrivacyMode.agentSnippet}
                  </pre>
                  <p className="text-[11px] leading-relaxed text-slate-500">
                    Apply mode settings on the local workstation agent and sync
                    active policy versions from the Policies tab.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Local Webhook Token Generator & OS Keychain Guidance */}
          <Card>
            <CardHeader
              title="Local Agent Webhook Token & OS Keychain Storage"
              subtitle="Authenticate local AI connector hooks exclusively on loopback (127.0.0.1) with a high-entropy token."
            />
            <CardContent className="space-y-4">
              <div>
                <p className="text-xs font-semibold text-slate-700">
                  Generate a 256-bit LOCAL_WEBHOOK_TOKEN locally
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-950 px-4 py-3 text-slate-100">
                  <Terminal className="h-4 w-4 shrink-0 text-indigo-400" />
                  <code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs text-emerald-300">
                    {WEBHOOK_TOKEN_COMMAND}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyCommand()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    {copiedCommand ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Copy Command
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-start gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 text-xs text-indigo-950">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                <div className="space-y-1">
                  <p className="font-semibold">
                    OS Keychain Security Requirement
                  </p>
                  <p className="leading-relaxed text-indigo-900/90">
                    Store <code className="font-mono">LOCAL_WEBHOOK_TOKEN</code>{' '}
                    and enrolled agent credentials inside your operating
                    system&apos;s native keychain (macOS Keychain, Windows
                    Credential Manager, or Linux Secret Service / libsecret).
                    Never commit tokens to <code className="font-mono">.env</code>{' '}
                    files, shell history, or source control, and ensure the
                    local webhook listener binds strictly to{' '}
                    <code className="font-mono">127.0.0.1</code>.
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* ================= TAB 3: RETENTION POLICIES ================= */}
      {activeTab === 'retention' && (
        <div className="space-y-5">
          {!canViewRetention ? (
            <Card>
              <CardContent>
                <EmptyState
                  icon={<Lock className="h-5 w-5" />}
                  title="Retention Settings Restricted"
                  description="Viewing retention policies requires MEMBER, ADMIN, or OWNER permissions. Managing or executing retention purges requires OWNER or ADMIN access."
                />
              </CardContent>
            </Card>
          ) : (
            <>
              {retentionError && (
                <ErrorBanner
                  title="Retention policy error"
                  message={retentionError}
                  onRetry={() => void loadRetention()}
                  onDismiss={() => setRetentionError(null)}
                />
              )}

              {/* Run Result Banner */}
              {runResult && (
                <Card className="border-emerald-200 bg-emerald-50/40">
                  <CardHeader
                    title="Retention Execution Summary"
                    subtitle="Completed workspace retention run results."
                    action={
                      <button
                        type="button"
                        onClick={() => setRunResult(null)}
                        className="text-xs font-medium text-slate-600 hover:text-slate-900"
                      >
                        Dismiss
                      </button>
                    }
                  />
                  <CardContent>
                    {Array.isArray(runResult) ? (
                      runResult.length === 0 ? (
                        <p className="text-xs text-slate-600">
                          No enabled retention rules were executed.
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {runResult.map((item) => (
                            <Badge
                              key={item.entityType}
                              variant="success"
                              size="md"
                              className="font-mono"
                            >
                              {item.entityType}:{' '}
                              {item.deleted === null
                                ? 'Not supported yet'
                                : `${formatNumber(item.deleted)} deleted`}
                            </Badge>
                          ))}
                        </div>
                      )
                    ) : (
                      <pre className="overflow-x-auto rounded-lg bg-white p-3 font-mono text-xs text-slate-800">
                        {JSON.stringify(runResult, null, 2)}
                      </pre>
                    )}
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader
                  title="Configured Retention Policies"
                  subtitle="Automatic data minimization windows enforced on historical telemetry and alerts."
                  action={
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void loadRetention()}
                        disabled={retentionLoading || !activeWorkspaceId}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${retentionLoading ? 'animate-spin' : ''}`}
                        />
                        Refresh
                      </button>
                      <RoleGate permission="retention:manage">
                        <button
                          type="button"
                          onClick={() => setRunConfirmOpen(true)}
                          disabled={!activeWorkspaceId}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-rose-500 disabled:opacity-50"
                        >
                          <Play className="h-3.5 w-3.5" />
                          Run Retention Now
                        </button>
                      </RoleGate>
                    </div>
                  }
                />
                <CardContent className="p-0">
                  {retentionLoading && retentionSettings.length === 0 ? (
                    <div className="p-5">
                      <TableSkeleton rows={3} />
                    </div>
                  ) : retentionSettings.length === 0 ? (
                    <div className="p-5">
                      <EmptyState
                        icon={<Database className="h-5 w-5" />}
                        title="No retention rules configured"
                        description="Create retention windows below to automatically purge expired events and alerts."
                      />
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-slate-200/80 text-left text-xs">
                        <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          <tr>
                            <th scope="col" className="px-5 py-3">
                              Entity Type
                            </th>
                            <th scope="col" className="px-4 py-3">
                              Retention Window
                            </th>
                            <th scope="col" className="px-4 py-3">
                              Status
                            </th>
                            <th scope="col" className="px-4 py-3">
                              Updated
                            </th>
                            {canManageRetention && (
                              <th scope="col" className="px-5 py-3 text-right">
                                Actions
                              </th>
                            )}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {retentionSettings.map((setting) => (
                            <tr key={setting.id} className="hover:bg-slate-50/80">
                              <td className="px-5 py-3.5 font-mono font-semibold text-slate-900">
                                {setting.entityType}
                              </td>
                              <td className="px-4 py-3.5">
                                <Badge variant="indigo" className="font-mono">
                                  {setting.retentionDays} days
                                </Badge>
                              </td>
                              <td className="px-4 py-3.5">
                                <StatusBadge
                                  status={setting.enabled ? 'ACTIVE' : 'DISABLED'}
                                />
                              </td>
                              <td className="px-4 py-3.5 text-slate-500">
                                {formatDateTime(setting.updatedAt)}
                              </td>
                              {canManageRetention && (
                                <td className="px-5 py-3.5 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleRunPreview(
                                          setting.entityType,
                                          setting.retentionDays,
                                        )
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                    >
                                      <Eye className="h-3 w-3 text-indigo-600" />
                                      Dry-Run Preview
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleToggleRetention(setting)
                                      }
                                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                    >
                                      {setting.enabled ? 'Disable' : 'Enable'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleDeleteRetention(setting)
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                      Delete
                                    </button>
                                  </div>
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </CardContent>
              </Card>

              <RoleGate permission="retention:manage">
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                  {/* Create Retention Rule */}
                  <Card>
                    <CardHeader
                      title="Create Retention Rule"
                      subtitle="Define a retention period per entity type."
                    />
                    <CardContent>
                      <form
                        onSubmit={(e) => void handleCreateRetention(e)}
                        className="space-y-4"
                      >
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor="ret-entity-type"
                              className="block text-xs font-semibold text-slate-700"
                            >
                              Entity Type
                            </label>
                            <select
                              id="ret-entity-type"
                              value={newRetentionType}
                              onChange={(e) =>
                                setNewRetentionType(
                                  e.target.value as RetentionEntityType,
                                )
                              }
                              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                            >
                              {RETENTION_ENTITY_TYPES.map((t) => (
                                <option key={t} value={t}>
                                  {t}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label
                              htmlFor="ret-days"
                              className="block text-xs font-semibold text-slate-700"
                            >
                              Retention Days
                            </label>
                            <input
                              id="ret-days"
                              type="number"
                              min={1}
                              max={3650}
                              value={newRetentionDays}
                              onChange={(e) =>
                                setNewRetentionDays(Number(e.target.value))
                              }
                              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                            />
                          </div>
                        </div>

                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                          <input
                            type="checkbox"
                            checked={newRetentionEnabled}
                            onChange={(e) =>
                              setNewRetentionEnabled(e.target.checked)
                            }
                            className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                          />
                          Enable immediately for scheduled &amp; manual runs
                        </label>

                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={creatingRetention}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            {creatingRetention ? 'Creating…' : 'Add Retention Rule'}
                          </button>
                        </div>
                      </form>
                    </CardContent>
                  </Card>

                  {/* Dry-Run Preview Card */}
                  <Card>
                    <CardHeader
                      title="Retention Dry-Run Preview"
                      subtitle="Estimate eligible records and cutoff date before executing a purge."
                    />
                    <CardContent className="space-y-4">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor="preview-entity-type"
                            className="block text-xs font-semibold text-slate-700"
                          >
                            Entity Type
                          </label>
                          <select
                            id="preview-entity-type"
                            value={previewEntityType}
                            onChange={(e) =>
                              setPreviewEntityType(
                                e.target.value as RetentionEntityType,
                              )
                            }
                            className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                          >
                            {RETENTION_ENTITY_TYPES.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label
                            htmlFor="preview-days"
                            className="block text-xs font-semibold text-slate-700"
                          >
                            Retention Days
                          </label>
                          <input
                            id="preview-days"
                            type="number"
                            min={1}
                            max={3650}
                            value={previewDays}
                            onChange={(e) =>
                              setPreviewDays(Number(e.target.value))
                            }
                            className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                          />
                        </div>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={previewLoading}
                          onClick={() =>
                            void handleRunPreview(previewEntityType, previewDays)
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          {previewLoading ? 'Calculating…' : 'Dry-Run Preview'}
                        </button>
                      </div>

                      {previewResult && (
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                                Records To Delete
                              </p>
                              <p className="mt-1 font-mono text-base font-semibold text-slate-900">
                                {previewResult.recordsToDelete !== null &&
                                previewResult.recordsToDelete !== undefined
                                  ? formatNumber(previewResult.recordsToDelete)
                                  : 'N/A'}
                              </p>
                            </div>
                            <div>
                              <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                                Cutoff Date
                              </p>
                              <p className="mt-1 font-mono text-xs font-semibold text-slate-900">
                                {formatDateTime(previewResult.cutoffDate)}
                              </p>
                            </div>
                          </div>
                          {previewResult.note && (
                            <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
                              {previewResult.note}
                            </p>
                          )}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </div>
              </RoleGate>
            </>
          )}
        </div>
      )}

      {/* ================= TAB 4: EXPORTS & DELETION REQUESTS ================= */}
      {activeTab === 'exports-deletions' && (
        <div className="space-y-5">
          {!canManageExports && !canManageDeletions ? (
            <Card>
              <CardContent>
                <EmptyState
                  icon={<Lock className="h-5 w-5" />}
                  title="Data Exports & Deletion Requests Restricted"
                  description="Exporting workspace telemetry and submitting right-to-erasure deletion requests require workspace OWNER or ADMIN permissions."
                />
              </CardContent>
            </Card>
          ) : (
            <>
              {dataOpsError && (
                <ErrorBanner
                  title="Data governance operation failed"
                  message={dataOpsError}
                  onRetry={() => void loadExportsAndDeletions()}
                  onDismiss={() => setDataOpsError(null)}
                />
              )}

              {/* Exports Card */}
              <Card>
                <CardHeader
                  title="Sanitized Data Exports (JSON / CSV)"
                  subtitle="Export metadata-only workspace telemetry for offline compliance archiving."
                  action={
                    <button
                      type="button"
                      onClick={() => void loadExportsAndDeletions()}
                      disabled={dataOpsLoading}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${dataOpsLoading ? 'animate-spin' : ''}`}
                      />
                      Refresh
                    </button>
                  }
                />
                <CardContent className="space-y-5">
                  <form
                    onSubmit={(e) => void handleCreateExport(e)}
                    className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2 lg:grid-cols-5"
                  >
                    <div>
                      <label
                        htmlFor="export-format"
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Format
                      </label>
                      <select
                        id="export-format"
                        value={exportFormat}
                        onChange={(e) =>
                          setExportFormat(e.target.value as ExportFormat)
                        }
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      >
                        <option value="JSON">JSON</option>
                        <option value="CSV">CSV</option>
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="export-from"
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        From (optional)
                      </label>
                      <input
                        id="export-from"
                        type="datetime-local"
                        value={exportFrom}
                        onChange={(e) => setExportFrom(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="export-to"
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        To (optional)
                      </label>
                      <input
                        id="export-to"
                        type="datetime-local"
                        value={exportTo}
                        onChange={(e) => setExportTo(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="export-event-code"
                        className="block text-[11px] font-semibold text-slate-600"
                      >
                        Event Type Code
                      </label>
                      <input
                        id="export-event-code"
                        type="text"
                        value={exportEventCode}
                        onChange={(e) => setExportEventCode(e.target.value)}
                        placeholder="e.g., file.read"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                      />
                    </div>
                    <div className="flex items-end">
                      <button
                        type="submit"
                        disabled={creatingExport}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {creatingExport ? 'Creating…' : 'Create Export'}
                      </button>
                    </div>
                  </form>

                  {dataOpsLoading && exportsList.length === 0 ? (
                    <TableSkeleton rows={3} />
                  ) : exportsList.length === 0 ? (
                    <EmptyState
                      icon={<FileDown className="h-5 w-5" />}
                      title="No export jobs yet"
                      description="Create a JSON or CSV export above to package sanitized workspace telemetry."
                    />
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                        <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          <tr>
                            <th scope="col" className="px-4 py-2.5">
                              Job
                            </th>
                            <th scope="col" className="px-4 py-2.5">
                              Format
                            </th>
                            <th scope="col" className="px-4 py-2.5">
                              Status
                            </th>
                            <th scope="col" className="px-4 py-2.5">
                              Requested
                            </th>
                            <th scope="col" className="px-4 py-2.5 text-right">
                              Actions
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {exportsList.map((job) => (
                            <tr key={job.id} className="hover:bg-slate-50/80">
                              <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                                Export #{job.id}
                              </td>
                              <td className="px-4 py-3">
                                <Badge variant="indigo" className="font-mono">
                                  {job.format}
                                </Badge>
                              </td>
                              <td className="px-4 py-3">
                                <StatusBadge status={job.status} />
                              </td>
                              <td className="px-4 py-3 text-slate-600">
                                {formatDateTime(job.requestedAt)}
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  {job.status === 'COMPLETED' && (
                                    <button
                                      type="button"
                                      disabled={downloadingExportId === job.id}
                                      onClick={() =>
                                        void handleDownloadExport(job)
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                                    >
                                      <Download className="h-3 w-3" />
                                      {downloadingExportId === job.id
                                        ? 'Downloading…'
                                        : 'Download'}
                                    </button>
                                  )}
                                  {(job.status === 'PENDING' ||
                                    job.status === 'RUNNING') && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleCancelExport(job)
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                                    >
                                      <XCircle className="h-3 w-3" />
                                      Cancel
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Deletion Requests Card */}
              <Card>
                <CardHeader
                  title="Data Deletion Requests & Verification"
                  subtitle="Submit scoped telemetry erasure requests and inspect cryptographic / count verification records."
                />
                <CardContent className="space-y-5">
                  <form
                    onSubmit={(e) => void handleCreateDeletion(e)}
                    className="grid grid-cols-1 gap-3 rounded-xl border border-rose-200/80 bg-rose-50/40 p-4 sm:grid-cols-2 lg:grid-cols-4"
                  >
                    <div>
                      <label
                        htmlFor="deletion-from"
                        className="block text-[11px] font-semibold text-slate-700"
                      >
                        From (optional)
                      </label>
                      <input
                        id="deletion-from"
                        type="datetime-local"
                        value={deletionFrom}
                        onChange={(e) => setDeletionFrom(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="deletion-to"
                        className="block text-[11px] font-semibold text-slate-700"
                      >
                        To (optional)
                      </label>
                      <input
                        id="deletion-to"
                        type="datetime-local"
                        value={deletionTo}
                        onChange={(e) => setDeletionTo(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="deletion-event-code"
                        className="block text-[11px] font-semibold text-slate-700"
                      >
                        Event Type Code
                      </label>
                      <input
                        id="deletion-event-code"
                        type="text"
                        value={deletionEventCode}
                        onChange={(e) => setDeletionEventCode(e.target.value)}
                        placeholder="Optional event code filter"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                      />
                    </div>
                    <div className="flex items-end">
                      <button
                        type="submit"
                        disabled={creatingDeletion}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {creatingDeletion
                          ? 'Submitting…'
                          : 'Create Deletion Request'}
                      </button>
                    </div>
                  </form>

                  {dataOpsLoading && deletionsList.length === 0 ? (
                    <TableSkeleton rows={3} />
                  ) : deletionsList.length === 0 ? (
                    <EmptyState
                      icon={<Trash2 className="h-5 w-5" />}
                      title="No deletion requests submitted"
                      description="Submitted data deletion requests and verification proofs will appear here."
                    />
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                        <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          <tr>
                            <th scope="col" className="px-4 py-2.5">
                              Request
                            </th>
                            <th scope="col" className="px-4 py-2.5">
                              Scope
                            </th>
                            <th scope="col" className="px-4 py-2.5">
                              Status
                            </th>
                            <th scope="col" className="px-4 py-2.5">
                              Requested
                            </th>
                            <th scope="col" className="px-4 py-2.5 text-right">
                              Actions
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {deletionsList.map((req) => (
                            <tr key={req.id} className="hover:bg-slate-50/80">
                              <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                                Request #{req.id}
                              </td>
                              <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                                {Object.keys(req.scope ?? {}).length > 0
                                  ? JSON.stringify(req.scope)
                                  : 'Workspace events'}
                              </td>
                              <td className="px-4 py-3">
                                <StatusBadge status={req.status} />
                              </td>
                              <td className="px-4 py-3 text-slate-600">
                                {formatDateTime(req.requestedAt)}
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleInspectVerification(req)
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    <Eye className="h-3 w-3 text-indigo-600" />
                                    View Verification
                                  </button>
                                  {(req.status === 'PENDING' ||
                                    req.status === 'RUNNING') && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleCancelDeletion(req)
                                      }
                                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                                    >
                                      <XCircle className="h-3 w-3" />
                                      Cancel
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      )}

      {/* ================= TAB 5: ACCOUNT & WORKSPACE ================= */}
      {activeTab === 'account' && (
        <div className="space-y-5">
          <AccountAccess refresh={refreshWorkspaces} />
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Update Own Profile (safe fields only) */}
            <Card>
              <CardHeader
                title="My Profile"
                subtitle="Update your display name, username, and email address."
              />
              <CardContent>
                <form
                  onSubmit={(e) => void handleUpdateProfile(e)}
                  className="space-y-4"
                >
                  {profileError && (
                    <ErrorBanner
                      title="Profile update failed"
                      message={profileError}
                      onDismiss={() => setProfileError(null)}
                    />
                  )}

                  <div>
                    <label
                      htmlFor="profile-display-name"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Display Name
                    </label>
                    <input
                      id="profile-display-name"
                      type="text"
                      required
                      value={profileDisplayName}
                      onChange={(e) => setProfileDisplayName(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="profile-username"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Username
                    </label>
                    <input
                      id="profile-username"
                      type="text"
                      required
                      value={profileUsername}
                      onChange={(e) => setProfileUsername(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="profile-email"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Email Address
                    </label>
                    <input
                      id="profile-email"
                      type="email"
                      required
                      value={profileEmail}
                      onChange={(e) => setProfileEmail(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingProfile}
                      className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                    >
                      {savingProfile ? 'Saving…' : 'Save Profile'}
                    </button>
                  </div>
                </form>
              </CardContent>
            </Card>

            {/* Change Password */}
            <Card>
              <CardHeader
                title="Change Password"
                subtitle="Changing your password will sign you out on all devices."
              />
              <CardContent>
                <form
                  onSubmit={(e) => void handleChangePassword(e)}
                  className="space-y-4"
                >
                  {passwordError && (
                    <ErrorBanner
                      title="Password change failed"
                      message={passwordError}
                      onDismiss={() => setPasswordError(null)}
                    />
                  )}

                  <div>
                    <label
                      htmlFor="current-password"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Current Password
                    </label>
                    <input
                      id="current-password"
                      type="password"
                      autoComplete="current-password"
                      required
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="new-password"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      New Password
                    </label>
                    <input
                      id="new-password"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={8}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="confirm-password"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Confirm New Password
                    </label>
                    <input
                      id="confirm-password"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingPassword}
                      className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                    >
                      {savingPassword ? 'Updating…' : 'Update Password'}
                    </button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </div>

          {/* Workspace Rename (OWNER / ADMIN) */}
          <RoleGate permission="workspace:update">
            <Card>
              <CardHeader
                title="Workspace Configuration"
                subtitle={
                  activeWorkspace
                    ? `Manage display name and metadata for Workspace #${activeWorkspace.id} (${activeWorkspace.workspaceType})`
                    : 'Select a workspace to configure'
                }
              />
              <CardContent>
                <form
                  onSubmit={(e) => void handleRenameWorkspace(e)}
                  className="space-y-4"
                >
                  {workspaceError && (
                    <ErrorBanner
                      title="Workspace update failed"
                      message={workspaceError}
                      onDismiss={() => setWorkspaceError(null)}
                    />
                  )}
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="min-w-[240px] flex-1">
                      <label
                        htmlFor="workspace-name-input"
                        className="block text-xs font-semibold text-slate-700"
                      >
                        Workspace Name
                      </label>
                      <input
                        id="workspace-name-input"
                        type="text"
                        required
                        value={workspaceNameInput}
                        onChange={(e) => setWorkspaceNameInput(e.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={savingWorkspace || !activeWorkspaceId}
                      className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-50"
                    >
                      {savingWorkspace ? 'Saving…' : 'Rename Workspace'}
                    </button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </RoleGate>

          {/* Danger Zone: Delete Workspace (OWNER only) */}
          <RoleGate permission="workspace:delete">
            <Card className="border-rose-300 bg-rose-50/40">
              <CardHeader
                title={
                  <span className="flex items-center gap-2 text-rose-800">
                    <ShieldAlert className="h-4 w-4 text-rose-600" />
                    Danger Zone — Delete Workspace
                  </span>
                }
                subtitle="Permanently remove this workspace and disconnect all associated members, devices, and guardrails."
              />
              <CardContent className="flex flex-wrap items-center justify-between gap-4">
                <p className="max-w-xl text-xs leading-relaxed text-rose-900">
                  Only the workspace <strong>OWNER</strong> can delete{' '}
                  <strong>{activeWorkspace?.name ?? 'this workspace'}</strong>.
                  This action is destructive and cannot be undone from the UI.
                </p>
                <button
                  type="button"
                  disabled={!activeWorkspace}
                  onClick={() => {
                    setDeleteWsConfirmText('');
                    setDeleteWsError(null);
                    setDeleteWsOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-rose-500 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete Workspace
                </button>
              </CardContent>
            </Card>
          </RoleGate>
        </div>
      )}

      {/* ================= MODALS ================= */}

      {/* Remove Member Confirmation Modal */}
      <Modal
        open={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        size="sm"
        title="Remove Workspace Member"
        subtitle="Revokes all workspace access for this user immediately."
        footer={
          <>
            <button
              type="button"
              onClick={() => setRemoveTarget(null)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmRemoveMember()}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
            >
              Remove Member
            </button>
          </>
        }
      >
        {removeTarget && (
          <p className="text-xs leading-relaxed text-slate-700">
            Are you sure you want to remove{' '}
            <strong>
              {removeTarget.user?.displayName ||
                removeTarget.user?.username ||
                `User #${getMemberTargetUserId(removeTarget)}`}
            </strong>{' '}
            ({removeTarget.role}) from{' '}
            <strong>{activeWorkspace?.name ?? 'this workspace'}</strong>?
          </p>
        )}
      </Modal>

      {/* Run Retention Confirmation Modal */}
      <Modal
        open={runConfirmOpen}
        onClose={() => setRunConfirmOpen(false)}
        size="sm"
        title="Execute Retention Policies Now"
        subtitle="Permanently purges records older than enabled retention thresholds."
        footer={
          <>
            <button
              type="button"
              onClick={() => setRunConfirmOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={runningRetention}
              onClick={() => void handleConfirmRunRetention()}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
            >
              {runningRetention ? 'Running Purge…' : 'Confirm & Run Retention'}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs leading-relaxed text-slate-700">
          <p>
            This immediately executes all <strong>ACTIVE</strong> retention
            settings in <strong>{activeWorkspace?.name}</strong>. Deleted events
            and alerts cannot be recovered.
          </p>
          <p className="flex items-center gap-1.5 text-slate-500">
            <Clock className="h-3.5 w-3.5" />
            Tip: Run a <strong>Dry-Run Preview</strong> first to verify eligible
            counts and cutoff timestamps.
          </p>
        </div>
      </Modal>

      {/* Deletion Verification Modal */}
      <Modal
        open={verificationModal !== null}
        onClose={() => setVerificationModal(null)}
        size="md"
        title={
          verificationModal
            ? `Deletion Request #${verificationModal.request.id} Verification`
            : 'Deletion Verification'
        }
        footer={
          <button
            type="button"
            onClick={() => setVerificationModal(null)}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Close
          </button>
        }
      >
        {verificationModal && (
          <div className="space-y-4">
            {verificationModal.loading ? (
              <LoadingState compact label="Loading verification proof…" />
            ) : verificationModal.error ? (
              <ErrorBanner
                title="Unable to load verification"
                message={verificationModal.error}
              />
            ) : verificationModal.data ? (
              <>
                <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <span className="font-mono text-xs font-semibold text-slate-800">
                    Request #{verificationModal.data.requestId ?? verificationModal.request.id}
                  </span>
                  <StatusBadge
                    status={
                      verificationModal.data.status ??
                      verificationModal.request.status
                    }
                  />
                </div>
                <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-emerald-300">
                  {JSON.stringify(
                    verificationModal.data.verification ?? verificationModal.data,
                    null,
                    2,
                  )}
                </pre>
              </>
            ) : null}
          </div>
        )}
      </Modal>

      {/* Delete Workspace Confirmation Modal (OWNER only) */}
      <Modal
        open={deleteWsOpen}
        onClose={() => setDeleteWsOpen(false)}
        size="sm"
        title="Confirm Workspace Deletion"
        subtitle="This action permanently deletes the workspace."
        footer={
          <>
            <button
              type="button"
              onClick={() => setDeleteWsOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={
                deletingWs ||
                deleteWsConfirmText.trim() !== (activeWorkspace?.name ?? '')
              }
              onClick={() => void handleDeleteWorkspace()}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
            >
              {deletingWs ? 'Deleting…' : 'Permanently Delete'}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          {deleteWsError && (
            <ErrorBanner
              title="Deletion failed"
              message={deleteWsError}
              onDismiss={() => setDeleteWsError(null)}
            />
          )}
          <p className="text-xs leading-relaxed text-slate-700">
            To confirm deletion, type the exact workspace name:{' '}
            <strong className="font-mono text-rose-700">
              {activeWorkspace?.name}
            </strong>
          </p>
          <input
            type="text"
            aria-label="Confirm workspace name"
            value={deleteWsConfirmText}
            onChange={(e) => setDeleteWsConfirmText(e.target.value)}
            placeholder={activeWorkspace?.name ?? 'Workspace name'}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
          />
        </div>
      </Modal>
    </div>
  );
}

export default SettingsPage;
