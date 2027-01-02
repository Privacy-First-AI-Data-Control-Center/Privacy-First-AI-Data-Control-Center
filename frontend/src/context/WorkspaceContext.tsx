import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { apiClient, getApiErrorMessage } from '../lib/api';
import { isValidRole } from '../lib/rbac';
import type {
  CreateWorkspaceRequest,
  Role,
  WorkspaceWithRole,
} from '../types/api';
import { useAuth } from './AuthContext';

const ACTIVE_WORKSPACE_KEY = 'pcc.session.activeWorkspaceId';

export interface WorkspaceContextValue {
  workspaces: WorkspaceWithRole[];
  activeWorkspace: WorkspaceWithRole | null;
  activeWorkspaceId: number | null;
  activeRole: Role | null;
  isLoading: boolean;
  error: string | null;
  selectWorkspace: (workspaceId: number) => void;
  refreshWorkspaces: (preferredWorkspaceId?: number) => Promise<WorkspaceWithRole[]>;
  createWorkspace: (payload: CreateWorkspaceRequest) => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function readStoredWorkspaceId(): number | null {
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_WORKSPACE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function storeWorkspaceId(id: number | null): void {
  try {
    if (id === null) {
      window.sessionStorage.removeItem(ACTIVE_WORKSPACE_KEY);
    } else {
      window.sessionStorage.setItem(ACTIVE_WORKSPACE_KEY, String(id));
    }
  } catch {
    // Ignore storage failures cleanly
  }
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();
  const [workspaces, setWorkspaces] = useState<WorkspaceWithRole[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<number | null>(
    readStoredWorkspaceId,
  );
  const [resolvedRoles, setResolvedRoles] = useState<Record<number, Role>>({});
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const refreshWorkspaces = useCallback(
    async (preferredWorkspaceId?: number): Promise<WorkspaceWithRole[]> => {
      if (!isAuthenticated) {
        setWorkspaces([]);
        setActiveWorkspaceId(null);
        setResolvedRoles({});
        setError(null);
        return [];
      }

      setIsLoading(true);
      setError(null);
      try {
        const list = await apiClient.workspaces.listMine();
        const normalized = Array.isArray(list) ? list : [];
        setWorkspaces(normalized);

        setActiveWorkspaceId((currentId) => {
          const candidateId = preferredWorkspaceId ?? currentId ?? readStoredWorkspaceId();
          if (
            candidateId !== null &&
            normalized.some((ws) => ws.id === candidateId)
          ) {
            storeWorkspaceId(candidateId);
            return candidateId;
          }
          const firstId = normalized[0]?.id ?? null;
          storeWorkspaceId(firstId);
          return firstId;
        });

        return normalized;
      } catch (err) {
        setError(getApiErrorMessage(err, 'Failed to load workspaces'));
        return [];
      } finally {
        setIsLoading(false);
      }
    },
    [isAuthenticated],
  );

  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      setWorkspaces([]);
      setActiveWorkspaceId(null);
      setResolvedRoles({});
      setError(null);
      setIsLoading(false);
      return;
    }
    void refreshWorkspaces();
  }, [authLoading, isAuthenticated, user?.id, refreshWorkspaces]);

  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === activeWorkspaceId) ?? null,
    [workspaces, activeWorkspaceId],
  );

  // If the workspace payload does not include `myRole`, derive membership role from the server.
  useEffect(() => {
    if (!activeWorkspace || !user) return;
    if (isValidRole(activeWorkspace.myRole)) return;
    if (resolvedRoles[activeWorkspace.id]) return;

    let cancelled = false;
    const workspaceId = activeWorkspace.id;

    async function resolveMembershipRole() {
      try {
        const members = await apiClient.members.list(workspaceId);
        if (cancelled) return;
        const match = members.find(
          (m) => m.user?.id === user?.id || m.userId === user?.id,
        );
        if (match && isValidRole(match.role)) {
          setResolvedRoles((prev) => ({ ...prev, [workspaceId]: match.role }));
          return;
        }
      } catch {
        // Fall through to ownership check or fail-closed VIEWER
      }

      if (cancelled) return;
      const isOwner =
        activeWorkspace?.ownerUser?.id === user?.id ||
        activeWorkspace?.ownerUserId === user?.id;
      setResolvedRoles((prev) => ({
        ...prev,
        [workspaceId]: isOwner ? 'OWNER' : 'VIEWER',
      }));
    }

    void resolveMembershipRole();
    return () => {
      cancelled = true;
    };
  }, [activeWorkspace, user, resolvedRoles]);

  const activeRole = useMemo<Role | null>(() => {
    if (!activeWorkspace) return null;
    if (isValidRole(activeWorkspace.myRole)) {
      return activeWorkspace.myRole;
    }
    if (resolvedRoles[activeWorkspace.id]) {
      return resolvedRoles[activeWorkspace.id];
    }
    if (
      user &&
      (activeWorkspace.ownerUser?.id === user.id ||
        activeWorkspace.ownerUserId === user.id)
    ) {
      return 'OWNER';
    }
    // Fail-closed while role resolution completes
    return 'VIEWER';
  }, [activeWorkspace, resolvedRoles, user]);

  const selectWorkspace = useCallback((workspaceId: number) => {
    setActiveWorkspaceId(workspaceId);
    storeWorkspaceId(workspaceId);
  }, []);

  const createWorkspace = useCallback(
    async (payload: CreateWorkspaceRequest): Promise<void> => {
      const previousIds = new Set(workspaces.map((ws) => ws.id));
      const created = await apiClient.workspaces.create(payload);
      const createdId =
        typeof created === 'object' && created !== null && 'id' in created
          ? created.id
          : undefined;
      const updated = await refreshWorkspaces(createdId);
      if (createdId === undefined) {
        const newlyAdded = updated.find((ws) => !previousIds.has(ws.id));
        if (newlyAdded) {
          selectWorkspace(newlyAdded.id);
        }
      }
    },
    [workspaces, refreshWorkspaces, selectWorkspace],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      workspaces,
      activeWorkspace,
      activeWorkspaceId,
      activeRole,
      isLoading,
      error,
      selectWorkspace,
      refreshWorkspaces,
      createWorkspace,
    }),
    [
      workspaces,
      activeWorkspace,
      activeWorkspaceId,
      activeRole,
      isLoading,
      error,
      selectWorkspace,
      refreshWorkspaces,
      createWorkspace,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider');
  }
  return ctx;
}
