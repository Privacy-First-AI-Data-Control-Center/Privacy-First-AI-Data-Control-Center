import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Cpu,
  KeyRound,
  Laptop,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldBan,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { API_BASE_URL, apiClient, getApiErrorMessage } from '../lib/api';
import { formatDateTime, formatNumber, formatRelativeTime } from '../lib/format';
import { hasPermission } from '../lib/rbac';
import type {
  AgentInstallation,
  Device,
  DeviceStatus,
  EnrollDeviceResponse,
  EnrollmentCodeResponse,
} from '../types/api';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingState,
  Modal,
  ReadOnlyNotice,
  RoleGate,
  StatCard,
  StatusBadge,
  TableSkeleton,
} from '../components/ui';

type StatusFilter = 'ALL' | DeviceStatus;

const STATUS_FILTERS: readonly StatusFilter[] = [
  'ALL',
  'ACTIVE',
  'PENDING',
  'DISABLED',
  'REVOKED',
];

const PLATFORM_OPTIONS = [
  { value: 'linux', label: 'Linux' },
  { value: 'darwin', label: 'macOS (darwin)' },
  { value: 'win32', label: 'Windows (win32)' },
];

function extractEnrolledDevice(
  response: EnrollDeviceResponse | Device | string,
): Device | null {
  if (!response || typeof response === 'string') {
    return null;
  }
  if ('device' in response && response.device && typeof response.device === 'object') {
    return response.device;
  }
  if ('id' in response && 'deviceName' in response) {
    return response;
  }
  return null;
}

function formatCountdown(expiresAt: string, nowMs: number): string {
  const target = new Date(expiresAt).getTime();
  if (Number.isNaN(target)) return '15m 00s';
  const remainingSec = Math.max(0, Math.floor((target - nowMs) / 1000));
  if (remainingSec === 0) return 'Expired';
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function buildApiOrigin(): string {
  if (/^https?:\/\//i.test(API_BASE_URL)) {
    return API_BASE_URL;
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}${API_BASE_URL.startsWith('/') ? '' : '/'}${API_BASE_URL}`;
  }
  return `http://127.0.0.1:3000${API_BASE_URL.startsWith('/') ? '' : '/'}${API_BASE_URL}`;
}

export function DevicesPage() {
  const { activeWorkspace, activeWorkspaceId, activeRole } = useWorkspace();

  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');

  // Installations & Details Modal state
  const [selectedDevice, setSelectedDevice] = useState<Device | null>(null);
  const [installations, setInstallations] = useState<AgentInstallation[]>([]);
  const [installationsLoading, setInstallationsLoading] = useState<boolean>(false);
  const [installationsError, setInstallationsError] = useState<string | null>(null);

  // Enroll Device Modal state
  const [enrollOpen, setEnrollOpen] = useState<boolean>(false);
  const [deviceName, setDeviceName] = useState<string>('');
  const [platform, setPlatform] = useState<string>('linux');
  const [osVersion, setOsVersion] = useState<string>('');
  const [hostName, setHostName] = useState<string>('');
  const [enrollSubmitting, setEnrollSubmitting] = useState<boolean>(false);
  const [enrollError, setEnrollError] = useState<string | null>(null);
  const [newlyEnrolledDevice, setNewlyEnrolledDevice] = useState<Device | null>(null);

  // One-Time Enrollment Code Modal state
  const [codeModalDevice, setCodeModalDevice] = useState<Device | null>(null);
  const [codeData, setCodeData] = useState<EnrollmentCodeResponse | null>(null);
  const [codeLoading, setCodeLoading] = useState<boolean>(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<'token' | 'curl' | 'agent' | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Revoke Confirmation Modal state
  const [revokeTarget, setRevokeTarget] = useState<Device | null>(null);
  const [revokeSubmitting, setRevokeSubmitting] = useState<boolean>(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const canManageDevices = hasPermission(activeRole, 'devices:manage');

  const fetchDevices = useCallback(
    async (workspaceId: number, isManualRefresh = false) => {
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const list = await apiClient.devices.list(workspaceId);
        setDevices(Array.isArray(list) ? list : []);
      } catch (err) {
        setError(getApiErrorMessage(err, 'Failed to load workspace devices.'));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!activeWorkspaceId) {
      setDevices([]);
      setError(null);
      return;
    }
    void fetchDevices(activeWorkspaceId, false);
  }, [activeWorkspaceId, fetchDevices]);

  // Countdown tick while One-Time Enrollment Code modal is open
  useEffect(() => {
    if (!codeModalDevice || !codeData?.expiresAt) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [codeModalDevice, codeData?.expiresAt]);

  const loadInstallations = useCallback(
    async (workspaceId: number, deviceId: number) => {
      setInstallationsLoading(true);
      setInstallationsError(null);
      try {
        const list = await apiClient.devices.installations(workspaceId, deviceId);
        setInstallations(Array.isArray(list) ? list : []);
      } catch (err) {
        setInstallationsError(
          getApiErrorMessage(err, 'Unable to fetch agent installations for this device.'),
        );
      } finally {
        setInstallationsLoading(false);
      }
    },
    [],
  );

  const openDeviceDetails = useCallback(
    (device: Device) => {
      setSelectedDevice(device);
      setInstallations(device.agentInstallations ?? []);
      setInstallationsError(null);
      if (activeWorkspaceId) {
        void loadInstallations(activeWorkspaceId, device.id);
      }
    },
    [activeWorkspaceId, loadInstallations],
  );

  const closeDeviceDetails = useCallback(() => {
    setSelectedDevice(null);
    setInstallations([]);
    setInstallationsError(null);
  }, []);

  const resetEnrollModal = useCallback(() => {
    if (enrollSubmitting) return;
    setEnrollOpen(false);
    setDeviceName('');
    setPlatform('linux');
    setOsVersion('');
    setHostName('');
    setEnrollError(null);
    setNewlyEnrolledDevice(null);
  }, [enrollSubmitting]);

  const handleEnrollSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!activeWorkspaceId || !canManageDevices) return;

    const trimmedName = deviceName.trim();
    const trimmedOs = osVersion.trim();
    const trimmedHost = hostName.trim();
    const trimmedPlatform = platform.trim() || 'linux';

    if (!trimmedName || !trimmedOs || !trimmedHost) {
      setEnrollError('Device name, OS version, and hostname are all required.');
      return;
    }

    setEnrollSubmitting(true);
    setEnrollError(null);
    try {
      const response = await apiClient.devices.enroll(activeWorkspaceId, {
        deviceName: trimmedName,
        platform: trimmedPlatform,
        osVersion: trimmedOs,
        hostName: trimmedHost,
      });

      const created = extractEnrolledDevice(response);
      await fetchDevices(activeWorkspaceId, true);

      if (created) {
        setNewlyEnrolledDevice(created);
        setStatusNotice(`Enrolled device "${created.deviceName}" (#${created.id}).`);
      } else {
        setStatusNotice(`Enrolled device "${trimmedName}".`);
        setEnrollOpen(false);
        setDeviceName('');
        setOsVersion('');
        setHostName('');
      }
    } catch (err) {
      setEnrollError(getApiErrorMessage(err, 'Failed to enroll device.'));
    } finally {
      setEnrollSubmitting(false);
    }
  };

  const openEnrollmentCodeModal = useCallback(
    async (device: Device) => {
      if (!activeWorkspaceId || !canManageDevices) return;
      setCodeModalDevice(device);
      setCodeData(null);
      setCodeError(null);
      setCopiedTarget(null);
      setCodeLoading(true);
      try {
        const res = await apiClient.devices.issueEnrollmentCode(
          activeWorkspaceId,
          device.id,
        );
        setCodeData(res);
      } catch (err) {
        setCodeError(
          getApiErrorMessage(
            err,
            'Could not issue a one-time enrollment code for this device.',
          ),
        );
      } finally {
        setCodeLoading(false);
      }
    },
    [activeWorkspaceId, canManageDevices],
  );

  // Immediately wipe one-time token from React state on close
  const closeEnrollmentCodeModal = useCallback(() => {
    setCodeModalDevice(null);
    setCodeData(null);
    setCodeError(null);
    setCopiedTarget(null);
  }, []);

  const handleCopyText = async (text: string, target: 'token' | 'curl' | 'agent') => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopiedTarget(target);
        window.setTimeout(() => {
          setCopiedTarget((current) => (current === target ? null : current));
        }, 2000);
      }
    } catch {
      // Gracefully ignore clipboard failures in restricted browser contexts
    }
  };

  const handleRevokeConfirm = async () => {
    if (!activeWorkspaceId || !revokeTarget || !canManageDevices) return;
    setRevokeSubmitting(true);
    setRevokeError(null);
    try {
      await apiClient.devices.revoke(activeWorkspaceId, revokeTarget.id);
      const revokedName = revokeTarget.deviceName;
      const revokedId = revokeTarget.id;
      setRevokeTarget(null);
      if (selectedDevice?.id === revokedId) {
        closeDeviceDetails();
      }
      setStatusNotice(
        `Device "${revokedName}" (#${revokedId}) has been revoked and its credentials invalidated.`,
      );
      await fetchDevices(activeWorkspaceId, true);
    } catch (err) {
      setRevokeError(getApiErrorMessage(err, 'Failed to revoke device.'));
    } finally {
      setRevokeSubmitting(false);
    }
  };

  const counts = useMemo(() => {
    return devices.reduce(
      (acc, d) => {
        acc.total += 1;
        if (d.deviceStatus === 'ACTIVE') acc.active += 1;
        else if (d.deviceStatus === 'PENDING') acc.pending += 1;
        else if (d.deviceStatus === 'REVOKED') acc.revoked += 1;
        return acc;
      },
      { total: 0, active: 0, pending: 0, revoked: 0 },
    );
  }, [devices]);

  const filteredDevices = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return devices.filter((device) => {
      if (statusFilter !== 'ALL' && device.deviceStatus !== statusFilter) {
        return false;
      }
      if (!query) return true;
      return (
        device.deviceName.toLowerCase().includes(query) ||
        device.hostName.toLowerCase().includes(query) ||
        device.platform.toLowerCase().includes(query) ||
        device.osVersion.toLowerCase().includes(query) ||
        String(device.id).includes(query)
      );
    });
  }, [devices, searchQuery, statusFilter]);

  if (!activeWorkspaceId || !activeWorkspace) {
    return (
      <EmptyState
        icon={<Laptop className="h-5 w-5" />}
        title="No workspace selected"
        description="Select or create a workspace to manage enrolled developer workstations and local agents."
      />
    );
  }

  const issuedToken = codeData?.enrollmentToken ?? codeData?.enrollmentCode ?? '';
  const apiOrigin = buildApiOrigin();

  const curlSnippet =
    codeModalDevice && issuedToken
      ? [
          `curl -X POST "${apiOrigin}/agent/enrollments/complete" \\`,
          `  -H "Content-Type: application/json" \\`,
          `  -d '{`,
          `    "enrollmentToken": "${issuedToken}",`,
          `    "deviceId": ${codeData?.deviceId ?? codeModalDevice.id},`,
          `    "installationId": "inst-${codeModalDevice.id}-01",`,
          `    "agentVersion": "1.0.0",`,
          `    "deviceName": "${codeModalDevice.deviceName}",`,
          `    "platform": "${codeModalDevice.platform}",`,
          `    "osVersion": "${codeModalDevice.osVersion}",`,
          `    "hostName": "${codeModalDevice.hostName}"`,
          `  }'`,
        ].join('\n')
      : '';

  const localAgentSnippet =
    codeModalDevice && issuedToken
      ? [
          `# Inside local-agent/ on workstation "${codeModalDevice.hostName}"`,
          `export BACKEND_BASE_URL="${apiOrigin}"`,
          `export AGENT_WORKSPACE_ID="${codeData?.workspaceId ?? activeWorkspaceId}"`,
          `export AGENT_DEVICE_ID="${codeData?.deviceId ?? codeModalDevice.id}"`,
          `export AGENT_ENROLLMENT_TOKEN="${issuedToken}"`,
          `npm run setup:hooks && npm start`,
        ].join('\n')
      : '';

  return (
    <div className="space-y-6">
      {activeRole === 'VIEWER' && <ReadOnlyNotice role={activeRole} />}

      {statusNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/90 px-4 py-3 text-xs text-emerald-900"
        >
          <span className="flex items-center gap-2 font-medium">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
            {statusNotice}
          </span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="text-xs font-semibold text-emerald-700 hover:text-emerald-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Device Summary KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total Devices"
          value={formatNumber(counts.total)}
          subtitle={`In ${activeWorkspace.name}`}
          tone="indigo"
          icon={<Laptop className="h-5 w-5" />}
        />
        <StatCard
          label="Active Agents"
          value={formatNumber(counts.active)}
          subtitle="Enforcing local guardrails"
          tone="emerald"
          icon={<ShieldCheck className="h-5 w-5" />}
        />
        <StatCard
          label="Pending Pairing"
          value={formatNumber(counts.pending)}
          subtitle="Awaiting enrollment exchange"
          tone="amber"
          icon={<Clock className="h-5 w-5" />}
        />
        <StatCard
          label="Revoked"
          value={formatNumber(counts.revoked)}
          subtitle="Credentials invalidated"
          tone={counts.revoked > 0 ? 'rose' : 'default'}
          icon={<ShieldBan className="h-5 w-5" />}
        />
      </div>

      {/* Main Devices Table Card */}
      <Card>
        <CardHeader
          title="Enrolled Workstations & Local Agents"
          subtitle="Device-bound credentials remain strictly isolated from browser user JWT sessions."
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void fetchDevices(activeWorkspaceId, true)}
                disabled={loading || refreshing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>

              <RoleGate permission="devices:manage">
                <button
                  type="button"
                  onClick={() => {
                    setNewlyEnrolledDevice(null);
                    setEnrollError(null);
                    setEnrollOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Enroll Device
                </button>
              </RoleGate>
            </div>
          }
        />

        {/* Search & Status Filter Toolbar */}
        <div className="flex flex-col gap-3 border-b border-slate-100 bg-slate-50/60 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-xs">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
            />
            <input
              type="search"
              aria-label="Search devices"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, hostname, platform…"
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div
            role="group"
            aria-label="Filter devices by status"
            className="flex flex-wrap items-center gap-1.5"
          >
            {STATUS_FILTERS.map((status) => {
              const active = statusFilter === status;
              return (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    active
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {status}
                </button>
              );
            })}
          </div>
        </div>

        <CardContent className="p-0">
          {error && (
            <div className="p-5">
              <ErrorBanner
                title="Could not load devices"
                message={error}
                onRetry={() => void fetchDevices(activeWorkspaceId, true)}
              />
            </div>
          )}

          {loading ? (
            <div className="p-5">
              <TableSkeleton rows={5} />
            </div>
          ) : !error && filteredDevices.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={<Laptop className="h-5 w-5" />}
                title={
                  devices.length === 0
                    ? 'No workstations enrolled yet'
                    : 'No devices match your filters'
                }
                description={
                  devices.length === 0
                    ? 'Enroll a developer workstation and issue a single-use enrollment code to connect the local privacy agent.'
                    : 'Adjust your search term or status filter to view other workspace devices.'
                }
                action={
                  devices.length === 0 ? (
                    <RoleGate permission="devices:manage">
                      <button
                        type="button"
                        onClick={() => setEnrollOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Enroll First Device
                      </button>
                    </RoleGate>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setStatusFilter('ALL');
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Clear Filters
                    </button>
                  )
                }
              />
            </div>
          ) : (
            !error && (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                  <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Device</th>
                      <th className="px-4 py-3">Platform / OS</th>
                      <th className="px-4 py-3">Hostname</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Last Seen</th>
                      <th className="px-5 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredDevices.map((device) => {
                      const isRevoked = device.deviceStatus === 'REVOKED';
                      return (
                        <tr
                          key={device.id}
                          className="transition-colors hover:bg-slate-50/80"
                        >
                          <td className="px-5 py-3.5">
                            <button
                              type="button"
                              onClick={() => openDeviceDetails(device)}
                              className="group text-left"
                            >
                              <p className="font-semibold text-slate-900 group-hover:text-indigo-600">
                                {device.deviceName}
                              </p>
                              <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                                Device #{device.id}
                              </p>
                            </button>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <span className="font-medium text-slate-800">
                              {device.platform}
                            </span>
                            <span className="ml-1.5 text-slate-500">
                              {device.osVersion}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 font-mono text-[11px] text-slate-600">
                            {device.hostName}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <StatusBadge status={device.deviceStatus} />
                          </td>
                          <td
                            className="whitespace-nowrap px-4 py-3.5 text-slate-500"
                            title={formatDateTime(device.lastSeenAt)}
                          >
                            {formatRelativeTime(device.lastSeenAt)}
                          </td>
                          <td className="whitespace-nowrap px-5 py-3.5 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => openDeviceDetails(device)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50"
                              >
                                <Cpu className="h-3 w-3 text-slate-500" />
                                Installations
                              </button>

                              <RoleGate permission="devices:manage">
                                <button
                                  type="button"
                                  disabled={isRevoked}
                                  title={
                                    isRevoked
                                      ? 'Revoked devices cannot receive enrollment codes'
                                      : 'Generate one-time enrollment code'
                                  }
                                  onClick={() => void openEnrollmentCodeModal(device)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  <KeyRound className="h-3 w-3" />
                                  Issue Code
                                </button>

                                <button
                                  type="button"
                                  disabled={isRevoked}
                                  title={
                                    isRevoked
                                      ? 'Device is already revoked'
                                      : 'Revoke device credentials'
                                  }
                                  onClick={() => {
                                    setRevokeError(null);
                                    setRevokeTarget(device);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  <ShieldBan className="h-3 w-3" />
                                  Revoke
                                </button>
                              </RoleGate>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          )}
        </CardContent>
      </Card>

      {/* Installations & Device Details Modal */}
      <Modal
        open={Boolean(selectedDevice)}
        onClose={closeDeviceDetails}
        size="lg"
        title={
          selectedDevice ? (
            <span className="flex items-center gap-2.5">
              <span>{selectedDevice.deviceName}</span>
              <StatusBadge status={selectedDevice.deviceStatus} />
            </span>
          ) : (
            'Device Details'
          )
        }
        subtitle={
          selectedDevice
            ? `Device #${selectedDevice.id} · ${selectedDevice.hostName} (${selectedDevice.platform} ${selectedDevice.osVersion})`
            : undefined
        }
        footer={
          selectedDevice ? (
            <>
              <RoleGate permission="devices:manage">
                {selectedDevice.deviceStatus !== 'REVOKED' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const target = selectedDevice;
                        closeDeviceDetails();
                        void openEnrollmentCodeModal(target);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      Issue Enrollment Code
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const target = selectedDevice;
                        closeDeviceDetails();
                        setRevokeError(null);
                        setRevokeTarget(target);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      <ShieldBan className="h-3.5 w-3.5" />
                      Revoke Device
                    </button>
                  </>
                )}
              </RoleGate>
              <button
                type="button"
                onClick={closeDeviceDetails}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
            </>
          ) : undefined
        }
      >
        {selectedDevice && (
          <div className="space-y-5">
            <dl className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs sm:grid-cols-3">
              <div>
                <dt className="text-[11px] font-medium text-slate-500">Hostname</dt>
                <dd className="mt-1 font-mono font-semibold text-slate-900">
                  {selectedDevice.hostName}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-slate-500">Platform / OS</dt>
                <dd className="mt-1 font-medium text-slate-900">
                  {selectedDevice.platform} · {selectedDevice.osVersion}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-slate-500">Last Seen</dt>
                <dd className="mt-1 font-medium text-slate-900">
                  {formatDateTime(selectedDevice.lastSeenAt)}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium text-slate-500">Enrolled</dt>
                <dd className="mt-1 text-slate-700">
                  {formatDateTime(selectedDevice.createdAt)}
                </dd>
              </div>
              {selectedDevice.revokedAt && (
                <div className="col-span-2">
                  <dt className="text-[11px] font-medium text-rose-600">Revoked At</dt>
                  <dd className="mt-1 font-medium text-rose-800">
                    {formatDateTime(selectedDevice.revokedAt)}
                  </dd>
                </div>
              )}
            </dl>

            <div>
              <div className="mb-3 flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  Agent Installations ({installations.length})
                </h4>
                <button
                  type="button"
                  onClick={() =>
                    void loadInstallations(activeWorkspaceId, selectedDevice.id)
                  }
                  disabled={installationsLoading}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 hover:text-indigo-500 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${installationsLoading ? 'animate-spin' : ''}`}
                  />
                  Refresh
                </button>
              </div>

              {installationsError && (
                <ErrorBanner
                  title="Unable to load installations"
                  message={installationsError}
                  onRetry={() =>
                    void loadInstallations(activeWorkspaceId, selectedDevice.id)
                  }
                />
              )}

              {installationsLoading ? (
                <LoadingState compact label="Fetching agent installations…" />
              ) : !installationsError && installations.length === 0 ? (
                <EmptyState
                  icon={<Cpu className="h-5 w-5" />}
                  title="No agent installations registered"
                  description="Issue a one-time enrollment code and complete local agent pairing on this workstation to activate protection."
                  className="py-8"
                />
              ) : (
                !installationsError && (
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <tr>
                          <th className="px-4 py-2.5">Installation ID</th>
                          <th className="px-4 py-2.5">Agent Version</th>
                          <th className="px-4 py-2.5">Status</th>
                          <th className="px-4 py-2.5">Last Heartbeat</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {installations.map((inst) => (
                          <tr key={inst.id}>
                            <td className="px-4 py-3 font-mono text-[11px] font-medium text-slate-900">
                              {inst.installationId}
                            </td>
                            <td className="px-4 py-3 font-mono text-[11px] text-slate-700">
                              v{inst.agentVersion}
                            </td>
                            <td className="px-4 py-3">
                              <StatusBadge status={inst.agentStatus} />
                            </td>
                            <td
                              className="px-4 py-3 text-slate-600"
                              title={formatDateTime(inst.lastHeartbeatAt)}
                            >
                              {formatRelativeTime(inst.lastHeartbeatAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Enroll Device Modal (OWNER / ADMIN) */}
      <Modal
        open={enrollOpen}
        onClose={resetEnrollModal}
        size="md"
        title={
          newlyEnrolledDevice ? 'Device Enrolled Successfully' : 'Enroll Developer Device'
        }
        subtitle={
          newlyEnrolledDevice
            ? 'Next step: generate a single-use enrollment code to pair the local privacy agent.'
            : `Register a workstation in ${activeWorkspace.name} before pairing its local agent.`
        }
      >
        {newlyEnrolledDevice ? (
          <div className="space-y-5">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-4 text-xs text-emerald-900">
              <p className="font-semibold">
                {newlyEnrolledDevice.deviceName} (#{newlyEnrolledDevice.id}) is ready
                for agent pairing.
              </p>
              <p className="mt-1 text-emerald-800">
                Hostname:{' '}
                <span className="font-mono font-semibold">
                  {newlyEnrolledDevice.hostName}
                </span>{' '}
                · {newlyEnrolledDevice.platform} {newlyEnrolledDevice.osVersion}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={resetEnrollModal}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Done
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = newlyEnrolledDevice;
                  setEnrollOpen(false);
                  setDeviceName('');
                  setOsVersion('');
                  setHostName('');
                  setNewlyEnrolledDevice(null);
                  void openEnrollmentCodeModal(target);
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500"
              >
                <KeyRound className="h-3.5 w-3.5" />
                Generate Enrollment Code
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleEnrollSubmit} className="space-y-4">
            {enrollError && (
              <ErrorBanner
                title="Enrollment failed"
                message={enrollError}
                onDismiss={() => setEnrollError(null)}
              />
            )}

            <div>
              <label
                htmlFor="enroll-device-name"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
              >
                Device Name
              </label>
              <input
                id="enroll-device-name"
                type="text"
                required
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="e.g., Shohag Linux Workstation"
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="enroll-platform"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
                >
                  Platform
                </label>
                <select
                  id="enroll-platform"
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                >
                  {PLATFORM_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="enroll-os-version"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
                >
                  OS Version
                </label>
                <input
                  id="enroll-os-version"
                  type="text"
                  required
                  value={osVersion}
                  onChange={(e) => setOsVersion(e.target.value)}
                  placeholder="e.g., Ubuntu 24.04"
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="enroll-hostname"
                className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
              >
                Hostname
              </label>
              <input
                id="enroll-hostname"
                type="text"
                required
                value={hostName}
                onChange={(e) => setHostName(e.target.value)}
                placeholder="e.g., dev-box-01"
                className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={resetEnrollModal}
                disabled={enrollSubmitting}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={enrollSubmitting}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-500 disabled:opacity-60"
              >
                {enrollSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Enroll Device
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* One-Time Enrollment Code Modal (OWNER / ADMIN) */}
      <Modal
        open={Boolean(codeModalDevice)}
        onClose={closeEnrollmentCodeModal}
        size="lg"
        title="One-Time Device Enrollment Code"
        subtitle={
          codeModalDevice
            ? `Pairing credential for ${codeModalDevice.deviceName} (#${codeModalDevice.id})`
            : undefined
        }
        footer={
          <button
            type="button"
            onClick={closeEnrollmentCodeModal}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            I Have Saved This Code
          </button>
        }
      >
        <div className="space-y-4">
          {/* Security Notice */}
          <div
            role="alert"
            className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs text-amber-900"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div className="space-y-1">
              <p className="font-semibold">
                Single-use secret — expires in 15 minutes and is never shown again.
              </p>
              <p className="text-amber-800">
                Copy this enrollment token now and exchange it from the target
                workstation. Closing this dialog permanently clears the token from your
                browser view.
              </p>
            </div>
          </div>

          {codeLoading && (
            <LoadingState compact label="Generating cryptographic one-time token…" />
          )}

          {codeError && (
            <ErrorBanner
              title="Failed to generate enrollment code"
              message={codeError}
              onRetry={
                codeModalDevice
                  ? () => void openEnrollmentCodeModal(codeModalDevice)
                  : undefined
              }
            />
          )}

          {!codeLoading && !codeError && codeData && issuedToken && (
            <>
              {/* Monospace Token Box + Expiry Countdown */}
              <div className="rounded-xl border border-slate-200 bg-slate-950 p-4 text-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Enrollment Token (Shown Once)
                  </span>
                  <div className="flex items-center gap-2">
                    <Badge variant="warning" size="sm">
                      <Clock className="h-3 w-3" />
                      Expires in {formatCountdown(codeData.expiresAt, nowMs)}
                    </Badge>
                    <button
                      type="button"
                      onClick={() => void handleCopyText(issuedToken, 'token')}
                      className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-indigo-500"
                    >
                      {copiedTarget === 'token' ? (
                        <>
                          <Check className="h-3 w-3" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy Token
                        </>
                      )}
                    </button>
                  </div>
                </div>
                <pre
                  data-testid="enrollment-token-value"
                  className="mt-3 overflow-x-auto break-all font-mono text-sm font-semibold text-emerald-300 select-all"
                >
                  {issuedToken}
                </pre>
                <p className="mt-2 text-[11px] text-slate-400">
                  Expires at: {formatDateTime(codeData.expiresAt)}
                </p>
              </div>

              {/* Local Agent CLI Snippet */}
              <div className="rounded-xl border border-slate-200 bg-slate-50">
                <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                    <Terminal className="h-3.5 w-3.5 text-indigo-600" />
                    local-agent Enrollment Setup
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyText(localAgentSnippet, 'agent')}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {copiedTarget === 'agent' ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
                <pre className="overflow-x-auto p-3.5 font-mono text-[11px] leading-relaxed text-slate-800">
                  {localAgentSnippet}
                </pre>
              </div>

              {/* Direct cURL Exchange Snippet */}
              <div className="rounded-xl border border-slate-200 bg-slate-50">
                <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                    <Terminal className="h-3.5 w-3.5 text-slate-600" />
                    Direct Enrollment Exchange (cURL)
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyText(curlSnippet, 'curl')}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {copiedTarget === 'curl' ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy cURL
                      </>
                    )}
                  </button>
                </div>
                <pre className="overflow-x-auto p-3.5 font-mono text-[11px] leading-relaxed text-slate-800">
                  {curlSnippet}
                </pre>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* Revoke Device Confirmation Modal (OWNER / ADMIN) */}
      <Modal
        open={Boolean(revokeTarget)}
        onClose={() => {
          if (!revokeSubmitting) {
            setRevokeTarget(null);
            setRevokeError(null);
          }
        }}
        size="sm"
        title="Revoke Device Credentials"
        subtitle={
          revokeTarget
            ? `Confirm immediate revocation for ${revokeTarget.deviceName} (#${revokeTarget.id})`
            : undefined
        }
        footer={
          <>
            <button
              type="button"
              disabled={revokeSubmitting}
              onClick={() => {
                setRevokeTarget(null);
                setRevokeError(null);
              }}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={revokeSubmitting}
              onClick={() => void handleRevokeConfirm()}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-rose-500 disabled:opacity-60"
            >
              {revokeSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Revoke Device
            </button>
          </>
        }
      >
        {revokeTarget && (
          <div className="space-y-4">
            {revokeError && (
              <ErrorBanner
                title="Revocation failed"
                message={revokeError}
                onDismiss={() => setRevokeError(null)}
              />
            )}

            <div className="rounded-xl border border-rose-200 bg-rose-50/90 p-4 text-xs text-rose-900">
              <p className="font-semibold">Immediate Credential Invalidation</p>
              <p className="mt-1 leading-relaxed text-rose-800">
                Revoking{' '}
                <span className="font-semibold">{revokeTarget.deviceName}</span> (
                <span className="font-mono">{revokeTarget.hostName}</span>) will
                immediately revoke all active device credentials and agent
                installations. Connected agents will fail authentication on their next
                heartbeat or telemetry sync.
              </p>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export default DevicesPage;
