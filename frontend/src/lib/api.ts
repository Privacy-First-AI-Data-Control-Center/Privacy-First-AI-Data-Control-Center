import type {
  AddWorkspaceMemberRequest,
  AgentInstallation,
  Alert,
  AlertActionRequest,
  AlertHistory,
  AlertStatistics,
  ApiErrorResponse,
  AssignAlertRequest,
  AuditLog,
  ChangePasswordRequest,
  ConnectorCapabilitiesResponse,
  ConnectorCapability,
  ConnectorType,
  CreateAlertRequest,
  CreateDeletionRequest,
  CreateExportRequest,
  CreateIntegrationRequest,
  CreatePolicyRequest,
  CreatePolicyRuleRequest,
  CreateReportRequest,
  CreateRetentionSettingRequest,
  CreateWorkspaceRequest,
  DashboardActivity,
  DashboardAlerts,
  DashboardOverview,
  DashboardPolicyPerformance,
  DashboardRisk,
  DashboardSensitiveData,
  DeletionRequest,
  DeletionVerificationResponse,
  Device,
  DeviceStatus,
  EnrollDeviceRequest,
  EnrollDeviceResponse,
  EnrollmentCodeResponse,
  EventAttribute,
  EventStatistics,
  EventTimeline,
  EventType,
  ExportJob,
  HealthStatus,
  Integration,
  IntegrationCapability,
  IntegrationTestResult,
  LoginRequest,
  LoginResponse,
  PaginatedEventsResponse,
  PaginatedIntegrationsResponse,
  Policy,
  PolicyRule,
  PolicyStatus,
  PolicyVersion,
  QueryAlertsParams,
  QueryAuditLogsParams,
  QueryEventsParams,
  RegisterRequest,
  Report,
  ReportRun,
  RetentionPreviewRequest,
  RetentionPreviewResponse,
  RetentionRunResponse,
  RetentionSetting,
  SimulatePolicyRequest,
  SimulatePolicyResponse,
  TelemetryEvent,
  TestPolicyRequest,
  TestPolicyResponse,
  UpdateAlertRequest,
  UpdateDeviceRequest,
  UpdateIntegrationRequest,
  UpdatePolicyRequest,
  UpdateRetentionSettingRequest,
  UpdateUserRequest,
  UpdateWorkspaceMemberRequest,
  UpdateWorkspaceRequest,
  User,
  Workspace,
  WorkspaceMember,
  WorkspaceWithRole,
} from '../types/api';

const ACCESS_TOKEN_KEY = 'pcc.session.accessToken';
const REFRESH_TOKEN_KEY = 'pcc.session.refreshToken';

export const API_BASE_URL = (
  import.meta.env?.VITE_API_BASE_URL || '/api/v1'
).replace(/\/+$/, '');

export class ApiError extends Error {
  readonly statusCode: number;
  readonly error: string;
  readonly details: string[];

  constructor(statusCode: number, message: string, error = 'Error', details: string[] = []) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.error = error;
    this.details = details;
  }
}

export function getApiErrorMessage(err: unknown, fallback = 'An unexpected error occurred'): string {
  if (err instanceof ApiError) {
    return err.message || fallback;
  }
  if (err instanceof Error) {
    return err.message || fallback;
  }
  return fallback;
}

// Browser credentials are session-in-memory only, including on shared phones.
let access: string | null = null;
let refresh: string | null = null;
export const tokenStorage = {
  getAccessToken: () => access,
  getRefreshToken: () => refresh,
  setTokens(accessToken: string, refreshToken?: string | null) {
    access = accessToken;
    refresh = refreshToken ?? null;
  },
  clear() {
    access = refresh = null;
    inFlightRefresh = null;
    try {
      sessionStorage.removeItem(ACCESS_TOKEN_KEY);
      sessionStorage.removeItem(REFRESH_TOKEN_KEY);
    } catch { /* private browsing */ }
  },
};

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  tokenStorage.clear();
  for (const listener of unauthorizedListeners) {
    try {
      listener();
    } catch {
      // Never allow listener errors to break auth teardown
    }
  }
}

function buildQueryString(params?: Record<string, string | number | boolean | null | undefined>): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const statusCode = response.status;
  const contentType = response.headers.get('content-type') ?? '';

  try {
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as Partial<ApiErrorResponse>;
      const rawMessage = payload.message;
      const details = Array.isArray(rawMessage)
        ? rawMessage.map(String)
        : rawMessage
          ? [String(rawMessage)]
          : [];
      const message =
        details.length > 0
          ? details.join('. ')
          : payload.error || response.statusText || 'Request failed';
      return new ApiError(statusCode, message, payload.error ?? 'Error', details);
    }

    const text = (await response.text()).trim();
    return new ApiError(
      statusCode,
      text || response.statusText || 'Request failed',
      response.statusText || 'Error',
    );
  } catch {
    return new ApiError(
      statusCode,
      response.statusText || 'Request failed',
      response.statusText || 'Error',
    );
  }
}

async function parseSuccessResponse<T>(response: Response, responseType: 'json' | 'blob' = 'json'): Promise<T> {
  if (responseType === 'blob') {
    return (await response.blob()) as T;
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    return (await response.json()) as T;
  }

  const text = await response.text();
  if (!text) {
    return undefined as T;
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    return text as T;
  }
}

let inFlightRefresh: Promise<boolean> | null = null;

async function refreshSessionTokens(): Promise<boolean> {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  const refreshToken = tokenStorage.getRefreshToken();
  if (!refreshToken) {
    return false;
  }

  inFlightRefresh = (async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ refreshToken }),
      });

      if (!response.ok) {
        return false;
      }

      const data = await parseSuccessResponse<Partial<LoginResponse>>(response);
      if (refreshToken !== refresh || !data?.accessToken) {
        return false;
      }

      tokenStorage.setTokens(data.accessToken, data.refreshToken ?? refreshToken);
      return true;
    } catch {
      return false;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  auth?: boolean;
  responseType?: 'json' | 'blob';
  signal?: AbortSignal;
  _retried?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    body,
    query,
    auth = true,
    responseType = 'json',
    signal,
    _retried = false,
  } = options;

  const url = `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}${buildQueryString(query)}`;
  const headers: Record<string, string> = {
    Accept: responseType === 'blob' ? '*/*' : 'application/json',
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (auth) {
    const token = tokenStorage.getAccessToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      cache: 'no-store',
      redirect: 'error',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: signal ?? AbortSignal.timeout(15000),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(
      0,
      'Unable to reach the Privacy Control Center API. Verify the backend server is running.',
      'NetworkError',
    );
  }

  if (response.status === 401 && auth && !_retried) {
    if (headers.Authorization !== `Bearer ${access}` && headers.Authorization) throw await parseErrorResponse(response);
    const refreshed = await refreshSessionTokens();
    if (refreshed) {
      return request<T>(path, { ...options, _retried: true });
    }
    if (headers.Authorization === `Bearer ${access}` || !access) notifyUnauthorized();
    throw await parseErrorResponse(response);
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return parseSuccessResponse<T>(response, responseType);
}

export const apiClient = {
  request,

  /* ----------------------------------- Health ---------------------------------- */
  health: {
    check: (signal?: AbortSignal) =>
      request<HealthStatus>('/health', { auth: false, signal }),
  },

  /* ------------------------------------ Auth ----------------------------------- */
  auth: {
    async login(payload: LoginRequest): Promise<LoginResponse> {
      const result = await request<LoginResponse | string>('/auth/login', {
        method: 'POST',
        body: payload,
        auth: false,
      });

      if (typeof result === 'string' || !result?.accessToken) {
        const message =
          typeof result === 'string' && result.trim().length > 0
            ? result
            : 'Invalid username, email, or password';
        throw new ApiError(401, message, 'Unauthorized');
      }

      tokenStorage.setTokens(result.accessToken, result.refreshToken);
      return result;
    },

    async register(payload: RegisterRequest): Promise<string | User> {
      try {
        return await request<string | User>('/auth/register', {
          method: 'POST',
          body: payload,
          auth: false,
        });
      } catch (err) {
        // Backward-compatible least-privilege fallback if backend DTO still requires `role`.
        if (
          err instanceof ApiError &&
          err.statusCode === 400 &&
          err.details.some((d) => /\brole\b/i.test(d))
        ) {
          return request<string | User>('/auth/register', {
            method: 'POST',
            body: { ...payload, role: 'MEMBER' },
            auth: false,
          });
        }
        throw err;
      }
    },

    refresh: (refreshToken: string) =>
      request<LoginResponse>('/auth/refresh', {
        method: 'POST',
        body: { refreshToken },
        auth: false,
      }),

    logout: () =>
      request<{ success: boolean; message: string } | string>('/auth/logout', {
        method: 'POST',
      }),

    forgotPassword: (email: string) => request<{ success: boolean }>('/auth/forgot-password', {method:'POST',auth:false,body:{email}}),
    resendVerification: (email: string) => request<{ success: boolean }>('/auth/resend-verification', {method:'POST',auth:false,body:{email}}),
    verifyEmail: (token: string) => request<{ success: boolean }>('/auth/verify-email', {method:'POST',auth:false,body:{token}}),
    sessions: () => request<{id:string;createdAt:string;expiresAt:string;current:boolean}[]>('/auth/sessions'),
    revokeSession: (sessionId:string) => request<{success:boolean}>(`/auth/sessions/${sessionId}`,{method:'DELETE'}),

    resetPassword: (payload: { token: string; newPassword: string }) =>
      request<{ success: boolean }>('/auth/reset-password', {
        method: 'POST', auth: false, body: payload,
      }),

    logoutAll: () =>
      request<{ success: boolean; message: string } | string>('/auth/logout-all', {
        method: 'POST',
      }),

    async me(): Promise<User> {
      try {
        return await request<User>('/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.statusCode === 404) {
          return request<User>('/user/me');
        }
        throw err;
      }
    },

    deleteAccount: () => request<string>('/user/me', { method: 'DELETE' }),

    updateProfile: (payload: UpdateUserRequest) =>
      request<string | User>('/user/me', {
        method: 'PATCH',
        body: payload,
      }),

    changePassword: (payload: ChangePasswordRequest) =>
      request<string>('/user/me/password', {
        method: 'PATCH',
        body: payload,
      }),
  },

  /* -------------------------------- Workspaces --------------------------------- */
  workspaces: {
    listMine: () => request<WorkspaceWithRole[]>('/user/me/workspaces'),
    get: (workspaceId: number) => request<Workspace>(`/workspace/${workspaceId}`),
    create: (payload: CreateWorkspaceRequest) =>
      request<string | Workspace>('/workspace', {
        method: 'POST',
        body: payload,
      }),
    update: (workspaceId: number, payload: UpdateWorkspaceRequest) =>
      request<string | Workspace>(`/workspace/${workspaceId}`, {
        method: 'PATCH',
        body: payload,
      }),
    delete: (workspaceId: number) =>
      request<string>(`/workspace/${workspaceId}`, {
        method: 'DELETE',
      }),
  },

  /* ---------------------------------- Members ---------------------------------- */
  invitations: {
    list: (workspaceId:number) => request<{id:string;email:string;role:string;expiresAt:string}[]>(`/workspaces/${workspaceId}/invitations`),
    send: (workspaceId:number,email:string,role:string) => request<{id:string}>(`/workspaces/${workspaceId}/invitations`,{method:'POST',body:{email,role}}),
    cancel: (workspaceId:number,invitationId:string) => request<{success:boolean}>(`/workspaces/${workspaceId}/invitations/${invitationId}`,{method:'DELETE'}),
    inbox: () => request<{id:string;name:string;role:string;expiresAt:string}[]>('/users/me/invitations'),
    accept: (invitationId:string) => request<{workspaceId:number}>(`/users/me/invitations/${invitationId}/accept`,{method:'POST'}),
  },
  members: {
    list: (workspaceId: number) =>
      request<WorkspaceMember[]>(`/workspace/${workspaceId}/members`),
    add: (workspaceId: number, payload: AddWorkspaceMemberRequest) =>
      request<string | WorkspaceMember>(`/workspace/${workspaceId}/members`, {
        method: 'POST',
        body: payload,
      }),
    updateRole: (
      workspaceId: number,
      memberId: number,
      payload: UpdateWorkspaceMemberRequest,
    ) =>
      request<string | WorkspaceMember>(
        `/workspace/${workspaceId}/members/${memberId}`,
        {
          method: 'PATCH',
          body: payload,
        },
      ),
    remove: (workspaceId: number, memberId: number) =>
      request<string>(`/workspace/${workspaceId}/members/${memberId}`, {
        method: 'DELETE',
      }),
  },

  /* --------------------------------- Dashboard --------------------------------- */
  dashboard: {
    overview: (workspaceId: number) =>
      request<DashboardOverview>(`/workspace/${workspaceId}/dashboard/overview`),
    activity: (workspaceId: number) =>
      request<DashboardActivity>(`/workspace/${workspaceId}/dashboard/activity`),
    risk: (workspaceId: number) =>
      request<DashboardRisk>(`/workspace/${workspaceId}/dashboard/risk`),
    sensitiveData: (workspaceId: number) =>
      request<DashboardSensitiveData>(
        `/workspace/${workspaceId}/dashboard/sensitive-data`,
      ),
    alerts: (workspaceId: number) =>
      request<DashboardAlerts>(`/workspace/${workspaceId}/dashboard/alerts`),
    policyPerformance: (workspaceId: number) =>
      request<DashboardPolicyPerformance>(
        `/workspace/${workspaceId}/dashboard/policy-performance`,
      ),
  },

  /* ---------------------------------- Devices ---------------------------------- */
  devices: {
    list: (workspaceId: number) =>
      request<Device[]>(`/workspaces/${workspaceId}/devices`),
    enroll: (workspaceId: number, payload: EnrollDeviceRequest) =>
      request<EnrollDeviceResponse | Device | string>(
        `/workspaces/${workspaceId}/devices/enroll`,
        {
          method: 'POST',
          body: payload,
        },
      ),
    get: (workspaceId: number, deviceId: number) =>
      request<Device>(`/workspaces/${workspaceId}/devices/${deviceId}`),
    update: (workspaceId: number, deviceId: number, payload: UpdateDeviceRequest) =>
      request<string | Device>(`/workspaces/${workspaceId}/devices/${deviceId}`, {
        method: 'PATCH',
        body: payload,
      }),
    issueEnrollmentCode: (workspaceId: number, deviceId: number) =>
      request<EnrollmentCodeResponse>(
        `/workspaces/${workspaceId}/devices/${deviceId}/enrollment-code`,
        { method: 'POST' },
      ),
    revoke: (workspaceId: number, deviceId: number) =>
      request<string>(`/workspaces/${workspaceId}/devices/${deviceId}/revoke`, {
        method: 'POST',
      }),
    status: (workspaceId: number, deviceId: number) =>
      request<DeviceStatus>(`/workspaces/${workspaceId}/devices/${deviceId}/status`),
    installations: (workspaceId: number, deviceId: number) =>
      request<AgentInstallation[]>(
        `/workspaces/${workspaceId}/devices/${deviceId}/installations`,
      ),
  },

  /* -------------------------------- Connectors --------------------------------- */
  connectors: {
    list: () => request<ConnectorType[]>('/connectors'),
    get: (connectorId: number) => request<ConnectorType>(`/connectors/${connectorId}`),
    capabilities: async (connectorId: number): Promise<ConnectorCapability[]> => {
      const res = await request<ConnectorCapabilitiesResponse | ConnectorCapability[]>(
        `/connectors/${connectorId}/capabilities`,
      );
      return Array.isArray(res) ? res : (res?.capabilities ?? []);
    },
  },

  /* ------------------------------- Integrations -------------------------------- */
  integrations: {
    list: async (
      workspaceId: number,
      query?: { status?: string; page?: number; limit?: number },
    ): Promise<Integration[]> => {
      const res = await request<PaginatedIntegrationsResponse | Integration[]>(
        `/workspaces/${workspaceId}/integrations`,
        { query },
      );
      return Array.isArray(res) ? res : (res?.items ?? []);
    },
    create: (workspaceId: number, payload: CreateIntegrationRequest) =>
      request<Integration>(`/workspaces/${workspaceId}/integrations`, {
        method: 'POST',
        body: payload,
      }),
    get: (workspaceId: number, integrationId: number) =>
      request<Integration>(`/workspaces/${workspaceId}/integrations/${integrationId}`),
    update: (
      workspaceId: number,
      integrationId: number,
      payload: UpdateIntegrationRequest,
    ) =>
      request<Integration>(`/workspaces/${workspaceId}/integrations/${integrationId}`, {
        method: 'PATCH',
        body: payload,
      }),
    test: (workspaceId: number, integrationId: number) =>
      request<IntegrationTestResult>(
        `/workspaces/${workspaceId}/integrations/${integrationId}/test`,
        { method: 'POST' },
      ),
    disconnect: (workspaceId: number, integrationId: number) =>
      request<Integration | string>(
        `/workspaces/${workspaceId}/integrations/${integrationId}/disconnect`,
        { method: 'POST' },
      ),
    delete: (workspaceId: number, integrationId: number) =>
      request<string | { deleted: boolean }>(
        `/workspaces/${workspaceId}/integrations/${integrationId}`,
        { method: 'DELETE' },
      ),
    capabilities: (workspaceId: number, integrationId: number) =>
      request<IntegrationCapability[]>(
        `/workspaces/${workspaceId}/integrations/${integrationId}/capabilities`,
      ),
    refreshCapabilities: (workspaceId: number, integrationId: number) =>
      request<IntegrationCapability[]>(
        `/workspaces/${workspaceId}/integrations/${integrationId}/capabilities/refresh`,
        { method: 'POST' },
      ),
  },

  /* --------------------------------- Policies ---------------------------------- */
  policies: {
    list: (workspaceId: number, status?: PolicyStatus) =>
      request<Policy[]>(`/workspaces/${workspaceId}/policy`, {
        query: status ? { Status: status } : undefined,
      }),
    create: (workspaceId: number, payload: CreatePolicyRequest) =>
      request<Policy & { currentVersion: PolicyVersion }>(
        `/workspaces/${workspaceId}/policy`,
        { method: 'POST', body: payload },
      ),
    get: (workspaceId: number, policyId: number) =>
      request<Policy & { currentVersion: PolicyVersion }>(
        `/workspaces/${workspaceId}/policy/${policyId}`,
      ),
    update: (workspaceId: number, policyId: number, payload: UpdatePolicyRequest) =>
      request<PolicyVersion>(`/workspaces/${workspaceId}/policy/${policyId}`, {
        method: 'PATCH',
        body: payload,
      }),
    delete: (workspaceId: number, policyId: number) =>
      request<unknown>(`/workspaces/${workspaceId}/policy/${policyId}`, {
        method: 'DELETE',
      }),
    enable: (workspaceId: number, policyId: number) =>
      request<Policy & { currentVersion: PolicyVersion | null }>(
        `/workspaces/${workspaceId}/policy/${policyId}/enable`,
        { method: 'POST' },
      ),
    disable: (workspaceId: number, policyId: number) =>
      request<Policy & { currentVersion: PolicyVersion | null }>(
        `/workspaces/${workspaceId}/policy/${policyId}/disable`,
        { method: 'POST' },
      ),
    versions: (workspaceId: number, policyId: number) =>
      request<PolicyVersion[]>(`/workspaces/${workspaceId}/policy/${policyId}/versions`),
    getVersion: (workspaceId: number, policyId: number, versionId: number) =>
      request<PolicyVersion>(
        `/workspaces/${workspaceId}/policy/${policyId}/versions/${versionId}`,
      ),
    activateVersion: (workspaceId: number, policyId: number, versionId: number) =>
      request<PolicyVersion>(
        `/workspaces/${workspaceId}/policy/${policyId}/versions/${versionId}/active`,
        { method: 'POST' },
      ),
    rules: (workspaceId: number, policyId: number, versionId: number) =>
      request<PolicyRule[]>(
        `/workspaces/${workspaceId}/policy/${policyId}/versions/${versionId}/rules`,
      ),
    addRule: (
      workspaceId: number,
      policyId: number,
      versionId: number,
      payload: CreatePolicyRuleRequest,
    ) =>
      request<PolicyRule>(
        `/workspaces/${workspaceId}/policy/${policyId}/versions/${versionId}/rules`,
        { method: 'POST', body: payload },
      ),
    updateRule: (
      workspaceId: number,
      policyId: number,
      versionId: number,
      ruleId: number,
      payload: Partial<CreatePolicyRuleRequest>,
    ) =>
      request<PolicyRule>(
        `/workspaces/${workspaceId}/policy/${policyId}/versions/${versionId}/rules/${ruleId}`,
        { method: 'PATCH', body: payload },
      ),
    removeRule: (
      workspaceId: number,
      policyId: number,
      versionId: number,
      ruleId: number,
    ) =>
      request<{ deleted: boolean }>(
        `/workspaces/${workspaceId}/policy/${policyId}/versions/${versionId}/rules/${ruleId}`,
        { method: 'DELETE', body: {} },
      ),
    test: (workspaceId: number, policyId: number, payload: TestPolicyRequest) =>
      request<TestPolicyResponse>(
        `/workspaces/${workspaceId}/policy/${policyId}/test`,
        { method: 'POST', body: payload },
      ),
    simulate: (workspaceId: number, payload: SimulatePolicyRequest) =>
      request<SimulatePolicyResponse>(
        `/workspaces/${workspaceId}/policy/simulate`,
        { method: 'POST', body: payload },
      ),
  },

  /* ---------------------------------- Events ----------------------------------- */
  events: {
    list: (workspaceId: number, params?: QueryEventsParams) =>
      request<PaginatedEventsResponse>(`/workspaces/${workspaceId}/events`, {
        query: params as Record<string, string | number | undefined>,
      }),
    statistics: (workspaceId: number, params?: { from?: string; to?: string }) =>
      request<EventStatistics>(`/workspaces/${workspaceId}/events/statistics`, {
        query: params,
      }),
    get: (workspaceId: number, eventId: string) =>
      request<TelemetryEvent>(
        `/workspaces/${workspaceId}/events/${encodeURIComponent(eventId)}`,
      ),
    attributes: (workspaceId: number, eventId: string) =>
      request<EventAttribute[]>(
        `/workspaces/${workspaceId}/events/${encodeURIComponent(eventId)}/attributes`,
      ),
    timeline: (workspaceId: number, eventId: string) =>
      request<EventTimeline>(
        `/workspaces/${workspaceId}/events/${encodeURIComponent(eventId)}/timeline`,
      ),
    eventTypes: (workspaceId: number) =>
      request<EventType[]>(`/workspaces/${workspaceId}/event-types`),
  },

  /* ---------------------------------- Alerts ----------------------------------- */
  alerts: {
    list: (workspaceId: number, params?: QueryAlertsParams) =>
      request<Alert[]>(`/workspace/${workspaceId}/alerts`, {
        query: params as Record<string, string | undefined>,
      }),
    create: (workspaceId: number, payload: CreateAlertRequest) =>
      request<Alert>(`/workspace/${workspaceId}/alerts`, {
        method: 'POST',
        body: payload,
      }),
    statistics: (workspaceId: number, params?: { from?: string; to?: string }) =>
      request<AlertStatistics>(`/workspace/${workspaceId}/alerts/statistics`, {
        query: params,
      }),
    get: (workspaceId: number, alertId: number) =>
      request<Alert>(`/workspace/${workspaceId}/alerts/${alertId}`),
    update: (workspaceId: number, alertId: number, payload: UpdateAlertRequest) =>
      request<string>(`/workspace/${workspaceId}/alerts/${alertId}`, {
        method: 'PATCH',
        body: payload,
      }),
    acknowledge: (workspaceId: number, alertId: number, payload: AlertActionRequest = {}) =>
      request<string>(`/workspace/${workspaceId}/alerts/${alertId}/acknowledge`, {
        method: 'POST',
        body: payload,
      }),
    resolve: (workspaceId: number, alertId: number, payload: AlertActionRequest = {}) =>
      request<string>(`/workspace/${workspaceId}/alerts/${alertId}/resolve`, {
        method: 'POST',
        body: payload,
      }),
    reopen: (workspaceId: number, alertId: number, payload: AlertActionRequest = {}) =>
      request<string>(`/workspace/${workspaceId}/alerts/${alertId}/reopen`, {
        method: 'POST',
        body: payload,
      }),
    assign: (workspaceId: number, alertId: number, payload: AssignAlertRequest) =>
      request<string>(`/workspace/${workspaceId}/alerts/${alertId}/assign`, {
        method: 'POST',
        body: payload,
      }),
    history: (workspaceId: number, alertId: number) =>
      request<AlertHistory[]>(`/workspace/${workspaceId}/alerts/${alertId}/history`),
  },

  /* -------------------------------- Audit Logs --------------------------------- */
  auditLogs: {
    list: (workspaceId: number, params?: QueryAuditLogsParams) =>
      request<AuditLog[]>(`/workspace/${workspaceId}/audit-logs`, {
        query: params as Record<string, string | number | undefined>,
      }),
    get: (workspaceId: number, logId: number) =>
      request<AuditLog>(`/workspace/${workspaceId}/audit-logs/${logId}`),
  },

  /* ------------------------ Retention, Exports, Deletions ---------------------- */
  retention: {
    list: (workspaceId: number) =>
      request<RetentionSetting[]>(`/workspace/${workspaceId}/retention-settings`),
    create: (workspaceId: number, payload: CreateRetentionSettingRequest) =>
      request<RetentionSetting>(`/workspace/${workspaceId}/retention-settings`, {
        method: 'POST',
        body: payload,
      }),
    update: (
      workspaceId: number,
      settingId: number,
      payload: UpdateRetentionSettingRequest,
    ) =>
      request<string>(`/workspace/${workspaceId}/retention-settings/${settingId}`, {
        method: 'PATCH',
        body: payload,
      }),
    delete: (workspaceId: number, settingId: number) =>
      request<string>(`/workspace/${workspaceId}/retention-settings/${settingId}`, {
        method: 'DELETE',
      }),
    preview: (workspaceId: number, payload: RetentionPreviewRequest) =>
      request<RetentionPreviewResponse>(`/workspace/${workspaceId}/retention/preview`, {
        method: 'POST',
        body: payload,
      }),
    run: (workspaceId: number) =>
      request<RetentionRunResponse>(`/workspace/${workspaceId}/retention/run`, {
        method: 'POST',
      }),
  },

  exports: {
    list: (workspaceId: number) =>
      request<ExportJob[]>(`/workspace/${workspaceId}/exports`),
    create: (workspaceId: number, payload: CreateExportRequest) =>
      request<ExportJob>(`/workspace/${workspaceId}/exports`, {
        method: 'POST',
        body: payload,
      }),
    cancel: (workspaceId: number, exportId: number) =>
      request<string>(`/workspace/${workspaceId}/exports/${exportId}/cancel`, {
        method: 'POST',
      }),
    download: (workspaceId: number, exportId: number) =>
      request<Blob>(`/workspace/${workspaceId}/exports/${exportId}/download`, {
        responseType: 'blob',
      }),
  },

  deletions: {
    list: (workspaceId: number) =>
      request<DeletionRequest[]>(`/workspace/${workspaceId}/deletion-requests`),
    create: (workspaceId: number, payload: CreateDeletionRequest) =>
      request<DeletionRequest>(`/workspace/${workspaceId}/deletion-requests`, {
        method: 'POST',
        body: payload,
      }),
    cancel: (workspaceId: number, requestId: number) =>
      request<string>(`/workspace/${workspaceId}/deletion-requests/${requestId}/cancel`, {
        method: 'POST',
      }),
    verification: (workspaceId: number, requestId: number) =>
      request<DeletionVerificationResponse>(
        `/workspace/${workspaceId}/deletion-requests/${requestId}/verification`,
      ),
  },

  /* ---------------------------------- Reports ---------------------------------- */
  reports: {
    get: (w:number, id:number) => request<Report>(`/workspaces/${w}/reports/${id}`),
    update: (w:number, id:number, body:CreateReportRequest) =>
      request<Report>(`/workspaces/${w}/reports/${id}`, {method:'PATCH',body}),
    remove: (w:number, id:number) => request<unknown>(`/workspaces/${w}/reports/${id}`, {method:'DELETE'}),
    getRun: (w:number, id:number, run:number) => request<ReportRun>(`/workspaces/${w}/reports/${id}/runs/${run}`),
    list: (workspaceId: number) =>
      request<Report[]>(`/workspaces/${workspaceId}/reports`),
    create: (workspaceId: number, payload: CreateReportRequest) =>
      request<Report>(`/workspaces/${workspaceId}/reports`, {
        method: 'POST',
        body: payload,
      }),
    triggerRun: (workspaceId: number, reportId: number) =>
      request<ReportRun>(`/workspaces/${workspaceId}/reports/${reportId}/runs`, {
        method: 'POST',
      }),
    listRuns: (workspaceId: number, reportId: number) =>
      request<ReportRun[]>(`/workspaces/${workspaceId}/reports/${reportId}/runs`),
    downloadRun: (workspaceId: number, reportId: number, runId: number) =>
      request<Blob>(
        `/workspaces/${workspaceId}/reports/${reportId}/runs/${runId}/download`,
        { responseType: 'blob' },
      ),
  },
};

export default apiClient;
