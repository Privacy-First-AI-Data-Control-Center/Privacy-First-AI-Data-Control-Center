export type Role = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';

export type AccountStatus =
  | 'PENDING_VERIFICATION'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'DEACTIVATED'
  | 'DELETED';

export type WorkspaceType = 'TEAM' | 'PERSONAL';
export type WorkspaceStatus = 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';

export type DeviceStatus = 'PENDING' | 'ACTIVE' | 'DISABLED' | 'REVOKED';
export type AgentStatus =
  | 'PENDING'
  | 'INSTALLING'
  | 'ACTIVE'
  | 'INACTIVE'
  | 'FAILED'
  | 'REVOKED';

export type IntegrationStatus = 'ACTIVE' | 'DISCONNECTED' | 'ERROR' | 'PENDING';

export type PolicyStatus = 'ACTIVE' | 'DISABLED' | 'ARCHIVED';
export type RuleType = 'SENSITIVE_DATA' | 'EVENT_TYPE' | 'INTEGRATION';
export type RuleEffect =
  | 'ALLOW'
  | 'WARN'
  | 'REQUIRE_APPROVAL'
  | 'REDACT'
  | 'BLOCK';

export type Severity = 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type AlertSeverity = Severity;
export type AlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
export type AlertType =
  | 'RISK_THRESHOLD'
  | 'POLICY_VIOLATION'
  | 'CONNECTOR_FAILURE'
  | 'UNEXPECTED_ACCESS';
export type AlertHistoryKind =
  | 'CREATED'
  | 'UPDATED'
  | 'ACKNOWLEDGED'
  | 'RESOLVED'
  | 'REOPENED'
  | 'ASSIGNED';

export type ActorType = 'USER' | 'SYSTEM' | 'AGENT';

export type RetentionEntityType =
  | 'EVENT'
  | 'ALERT'
  | 'FINDING'
  | 'RISK_FINDING'
  | 'POLICY_DECISION'
  | 'EXPORT_JOB'
  | 'REPORT_RUN';

export type ExportFormat = 'JSON' | 'CSV';
export type ExportStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type DeletionStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type ReportType =
  | 'EXECUTIVE_SUMMARY'
  | 'ACTIVITY_SUMMARY'
  | 'PRIVACY_FINDINGS'
  | 'POLICY_COMPLIANCE'
  | 'CONNECTOR_COVERAGE';
export type ReportFormat = 'CSV' | 'JSON';
export type ReportRunStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface ApiErrorResponse {
  success: false;
  statusCode: number;
  error: string;
  message: string | string[];
  path?: string;
  timestamp?: string;
}

/* --------------------------------- Auth & Users -------------------------------- */

export interface User {
  id: number;
  email: string;
  username: string;
  displayName: string;
  role: Role;
  accountStatus?: AccountStatus;
  emailVerifiedAt?: string | null;
  lastLoginAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface LoginRequest {
  userId: string;
  password: string;
}

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  user?: User;
}

export interface RegisterRequest {
  email: string;
  username: string;
  passwordHash: string;
  displayName: string;
}

export interface UpdateUserRequest {
  displayName?: string;
  username?: string;
  email?: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

/* ----------------------------- Workspaces & Members ---------------------------- */

export interface Workspace {
  id: number;
  name: string;
  workspaceType: WorkspaceType;
  workspaceStatus: WorkspaceStatus;
  ownerUser?: Pick<User, 'id' | 'username' | 'email' | 'displayName'>;
  ownerUserId?: number;
  createdAt: string;
  updatedAt: string;
  myRole?: Role;
}

export type WorkspaceWithRole = Workspace & { myRole?: Role };

export interface CreateWorkspaceRequest {
  name: string;
  workspaceType: WorkspaceType;
  workspaceStatus?: WorkspaceStatus;
}

export interface UpdateWorkspaceRequest {
  name?: string;
  workspaceType?: WorkspaceType;
  workspaceStatus?: WorkspaceStatus;
}

export interface WorkspaceMember {
  id: number;
  role: Role;
  joinedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  user?: Pick<User, 'id' | 'username' | 'email' | 'displayName' | 'role'>;
  userId?: number;
  workspaceId?: number;
}

export interface AddWorkspaceMemberRequest {
  userId: number;
  role: Role;
}

export interface UpdateWorkspaceMemberRequest {
  role: Role;
}

/* ---------------------------------- Dashboard ---------------------------------- */

export interface DashboardOverview {
  events: {
    total: number;
    last24Hours: number;
    lastEventAt: string | null;
  };
  openAlerts: number;
  openFindings: number;
  highRiskFindings: number;
  activeIntegrations: number;
}

export interface DashboardActivityEvent {
  id: number;
  occurredAt: string;
  deviceId: string;
  severity: string;
  summary: string;
  eventType?: {
    code: string;
    category: string;
  };
}

export interface DashboardActivity {
  recentEvents: DashboardActivityEvent[];
  last7Days: {
    total: number;
    perDay: Record<string, number>;
    perCategory: Record<string, number>;
  };
}

export interface DashboardTopRisk {
  id: number;
  riskScore: number;
  severity: string;
  explanation?: string;
  createdAt: string;
  event?: {
    id: number;
    summary: string;
    occurredAt: string;
  };
}

export interface DashboardRisk {
  total: number;
  averageScore: number | null;
  bySeverity: Record<string, number>;
  topRisks: DashboardTopRisk[];
}

export interface DashboardSensitiveData {
  totalFindings: number;
  byType: Record<string, number>;
  byStatus: Record<string, number>;
}

export interface DashboardAlerts {
  total: number;
  byStatus: {
    open: number;
    acknowledged: number;
    resolved: number;
  };
  bySeverity: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    info: number;
  };
  recentOpen: Alert[];
}

export interface DashboardPolicyPerformance {
  totalDecisions: number;
  byDecision: Record<string, number>;
  averageLatencyMs: number;
}

/* ----------------------------------- Devices ----------------------------------- */

export interface AgentInstallation {
  id: number;
  installationId: string;
  agentVersion: string;
  agentStatus: AgentStatus;
  installedAt: string;
  lastHeartbeatAt: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface Device {
  id: number;
  deviceName: string;
  platform: string;
  osVersion: string;
  hostName: string;
  deviceStatus: DeviceStatus;
  lastSeenAt: string;
  revokedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  agentInstallations?: AgentInstallation[];
}

export interface EnrollDeviceRequest {
  deviceName: string;
  platform: string;
  osVersion: string;
  hostName: string;
  deviceStatus?: DeviceStatus;
}

export interface UpdateDeviceRequest {
  deviceName?: string;
  platform?: string;
  osVersion?: string;
  hostName?: string;
  deviceStatus?: DeviceStatus;
}

export interface EnrollmentCodeResponse {
  enrollmentToken: string;
  enrollmentCode?: string;
  expiresAt: string;
  deviceId: number;
  workspaceId: number;
}

export interface EnrollDeviceResponse {
  message: string;
  device: Device;
}

/* -------------------------- Connectors & Integrations -------------------------- */

export interface ConnectorCapability {
  id?: number;
  capabilityKey?: string;
  key?: string;
  name?: string;
  supported?: boolean;
  enabled?: boolean;
  description?: string;
  enforcementSupported?: boolean;
  monitoringSupported?: boolean;
  [key: string]: unknown;
}

export interface ConnectorType {
  id: number;
  slug: string;
  displayName: string;
  vendor: string;
  documentationUrl?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface IntegrationCapability {
  id: number;
  capabilityKey?: string;
  key?: string;
  name?: string;
  supported?: boolean;
  enabled?: boolean;
  status?: string;
  details?: Record<string, unknown>;
}

export interface Integration {
  id: number;
  displayName: string;
  deviceId?: string | null;
  version: string;
  status: IntegrationStatus;
  secretReference?: string | null;
  connectedAt?: string | null;
  disconnectedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  connectorType?: ConnectorType;
  capabilities?: IntegrationCapability[];
}

export interface CreateIntegrationRequest {
  connectorTypeId: number;
  displayName: string;
  deviceId?: string;
  version?: string;
  status?: IntegrationStatus;
  secretReference?: string;
}

export interface UpdateIntegrationRequest {
  displayName?: string;
  deviceId?: string;
  version?: string;
  status?: IntegrationStatus;
  secretReference?: string;
}

export interface ConnectorCapabilitiesResponse {
  connectorId: number;
  slug: string;
  displayName: string;
  capabilities: ConnectorCapability[];
}

export interface PaginatedIntegrationsResponse {
  items: Integration[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface IntegrationTestResult {
  integrationId?: number;
  connectorSlug?: string;
  reachable?: boolean;
  capabilitiesCount?: number;
  success?: boolean;
  healthy?: boolean;
  status?: string;
  message?: string;
  checkedAt?: string;
  latencyMs?: number;
  [key: string]: unknown;
}

/* ----------------------------------- Policies ---------------------------------- */

export interface PolicyRule {
  id: number;
  ruleType: RuleType;
  condition: Record<string, unknown>;
  effect: RuleEffect;
  actionConfig?: Record<string, unknown> | null;
  enabled: boolean;
  position: number;
}

export interface PolicyVersion {
  id: number;
  versionNumber: number;
  definitionSnapshot: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  policy_rules?: PolicyRule[];
  rules?: PolicyRule[];
  isActive?: boolean;
}

export interface Policy {
  id: number;
  name: string;
  description?: string | null;
  status: PolicyStatus;
  priority: number;
  createdAt: string;
  updatedAt: string;
  currentVersion?: PolicyVersion | null;
  policy_versions?: PolicyVersion[];
}

export interface CreatePolicyRuleRequest {
  ruleType: RuleType;
  condition: Record<string, unknown>;
  effect: RuleEffect;
  actionConfig?: Record<string, unknown> | null;
  enabled?: boolean;
  position?: number;
}

export interface CreatePolicyRequest {
  name: string;
  description?: string;
  status?: PolicyStatus;
  priority?: number;
  rules?: CreatePolicyRuleRequest[];
}

export interface UpdatePolicyRequest {
  name?: string;
  description?: string;
  status?: PolicyStatus;
  priority?: number;
  rules?: CreatePolicyRuleRequest[];
}

export interface TestPolicyRequest {
  versionId?: number;
  eventType?: string;
  integration?: string;
  sensitiveType?: string[];
  sensitiveTypes?: string[];
}

export interface TestPolicyResponse {
  versionId: number;
  decision: RuleEffect;
  reason: string;
  matchedRuleIds?: number[];
}

export interface SimulatePolicyRequest {
  deviceId?: string;
  connector?: string;
  eventType?: string;
  toolName?: string;
  pathClass?: string;
  commandRiskLevel?: string;
  categories?: string[];
}

export interface SimulatePolicyResponse {
  decision: RuleEffect;
  matchedPolicyId: number | null;
  matchedPolicyName: string | null;
  matchedRuleId: number | null;
  reasonCode: string;
  categories: string[];
  reason?: string;
}

/* ------------------------------------ Events ----------------------------------- */

export interface EventType {
  id: number;
  code: string;
  category: string;
  description?: string;
}

export interface EventSource {
  id: number;
  sourceKind: string;
  sourceVersion?: string;
  sourceInstance?: string;
}

export interface EventAttribute {
  id: number;
  attributeKey: string;
  jsonValue?: unknown;
  valueType: string;
  stringValue?: string | null;
  numericValue?: number | null;
  booleanValue?: boolean | null;
  isSensitive: boolean;
  isRedacted: boolean;
}

export interface TelemetryEvent {
  id: number;
  eventId: string;
  deviceId: string;
  occurredAt: string;
  receivedAt: string;
  severity: string;
  confidence: string;
  summary: string;
  payloadReference?: string | null;
  correlationId?: string | null;
  schemaVersion: string;
  dedupeKey?: string;
  createdAt: string;
  eventType?: EventType;
  eventSource?: EventSource | null;
  attributes?: EventAttribute[];
}

export interface PaginatedEventsResponse {
  data: TelemetryEvent[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

export interface QueryEventsParams {
  integrationId?: number;
  eventType?: string;
  severity?: string;
  deviceId?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

export interface EventStatistics {
  totalEvents: number;
  byCategory: Array<{ category: string; count: string | number }>;
  bySeverity: Array<{ severity: string; count: string | number }>;
}

export interface EventTimeline {
  eventId: string;
  occuredAt?: string;
  occurredAt?: string;
  receivedAt: string;
  latencyMs: number;
  schemaVersion: string;
}

/* ------------------------------------ Alerts ----------------------------------- */

export interface AlertHistory {
  id: number;
  alertId: number;
  actorUserId: number | null;
  actorUser?: Pick<User, 'id' | 'username' | 'displayName' | 'email'> | null;
  eventKind: AlertHistoryKind;
  note: string | null;
  createdAt: string;
}

export interface Alert {
  id: number;
  workspaceId: number;
  riskFindingId: number | null;
  assignedUserId: number | null;
  assignedUser?: Pick<User, 'id' | 'username' | 'displayName' | 'email'> | null;
  alertType: AlertType;
  title: string;
  severity: AlertSeverity;
  status: AlertStatus;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  histories?: AlertHistory[];
}

export interface CreateAlertRequest {
  riskFindingId?: number;
  alertType: AlertType;
  title: string;
  severity: AlertSeverity;
}

export interface UpdateAlertRequest {
  title?: string;
  severity?: AlertSeverity;
  alertType?: AlertType;
}

export interface AlertActionRequest {
  note?: string;
}

export interface AssignAlertRequest {
  assignedUserId: number | null;
  note?: string;
}

export interface QueryAlertsParams {
  status?: AlertStatus | '';
  severity?: AlertSeverity | '';
}

export interface AlertStatistics {
  total?: number;
  byStatus?: Record<string, number>;
  bySeverity?: Record<string, number>;
  [key: string]: unknown;
}

/* ---------------------------------- Audit Logs --------------------------------- */

export interface AuditLog {
  id: number;
  workspaceId: number;
  actorUserId: number | null;
  actorUser?: Pick<User, 'id' | 'username' | 'displayName' | 'email'> | null;
  actorType: ActorType;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata?: Record<string, unknown> | null;
  requestId: string | null;
  sourceIpHash: string | null;
  occurredAt: string;
}

export interface QueryAuditLogsParams {
  action?: string;
  actorUserId?: number;
  targetType?: string;
  from?: string;
  to?: string;
}

/* ----------------------- Retention, Exports, Deletions ------------------------- */

export interface RetentionSetting {
  id: number;
  workspaceId: number;
  updatedBy: number | null;
  entityType: RetentionEntityType;
  retentionDays: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateRetentionSettingRequest {
  entityType: RetentionEntityType;
  retentionDays: number;
  enabled?: boolean;
}

export interface UpdateRetentionSettingRequest {
  retentionDays?: number;
  enabled?: boolean;
}

export interface RetentionPreviewRequest {
  entityType: RetentionEntityType;
  retentionDays: number;
}

export interface RetentionPreviewResponse {
  entityType?: RetentionEntityType;
  retentionDays?: number;
  cutoffDate?: string;
  recordsToDelete?: number | null;
  affectedCount?: number;
  eligibleCount?: number;
  note?: string;
  [key: string]: unknown;
}

export type RetentionRunResponse =
  | Array<{ entityType: string; deleted: number | null }>
  | {
      executedAt?: string;
      results?: Record<string, unknown>;
      [key: string]: unknown;
    };

export interface ExportJob {
  id: number;
  workspaceId: number;
  requestedBy: number | null;
  format: ExportFormat;
  filters: Record<string, unknown>;
  status: ExportStatus;
  fileReference: string | null;
  errorCode: string | null;
  requestedAt: string;
  completedAt: string | null;
  expiresAt: string | null;
}

export interface CreateExportRequest {
  format: ExportFormat;
  from?: string;
  to?: string;
  eventTypeCode?: string;
}

export interface DeletionRequest {
  id: number;
  workspaceId: number;
  requestedBy: number | null;
  scope: Record<string, unknown>;
  status: DeletionStatus;
  verification: Record<string, unknown> | null;
  errorCode: string | null;
  requestedAt: string;
  completedAt: string | null;
}

export interface CreateDeletionRequest {
  from?: string;
  to?: string;
  eventTypeCode?: string;
}

export interface DeletionVerificationResponse {
  requestId?: number;
  status?: DeletionStatus;
  verification?: Record<string, unknown> | null;
  [key: string]: unknown;
}

/* ----------------------------------- Reports ----------------------------------- */

export interface Report {
  id: number;
  name: string;
  description?: string | null;
  reportType: ReportType;
  format: ReportFormat;
  filters?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReportRun {
  id: number;
  status: ReportRunStatus;
  format?: ReportFormat;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  errorMessage?: string | null;
}

export interface CreateReportRequest {
  name: string;
  description?: string;
  reportType: ReportType;
  format: ReportFormat;
  filters?: Record<string, unknown>;
}

/* ------------------------------------ Health ----------------------------------- */

export interface HealthStatus {
  status: 'ok' | 'error' | string;
  database?: 'up' | 'down' | string;
  uptime?: number;
  timestamp?: string;
}