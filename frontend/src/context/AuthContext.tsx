import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { apiClient, onUnauthorized, tokenStorage } from '../lib/api';
import type { LoginRequest, RegisterRequest, User } from '../types/api';

const ACTIVE_WORKSPACE_KEY = 'pcc.session.activeWorkspaceId';

export interface AuthContextValue {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (credentials: LoginRequest) => Promise<User>;
  register: (payload: RegisterRequest) => Promise<string | User>;
  logout: () => Promise<void>;
  clearLocalSession: () => void;
  refreshUser: () => Promise<User | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const clearLocalSession = useCallback(() => {
    tokenStorage.clear();
    try {
      window.sessionStorage.removeItem(ACTIVE_WORKSPACE_KEY);
    } catch {
      // Ignore storage access errors
    }
    setUser(null);
  }, []);

  const refreshUser = useCallback(async (): Promise<User | null> => {
    const token = tokenStorage.getAccessToken();
    if (!token) {
      setUser(null);
      return null;
    }

    try {
      const profile = await apiClient.auth.me();
      setUser(profile);
      return profile;
    } catch {
      clearLocalSession();
      return null;
    }
  }, [clearLocalSession]);

  useEffect(() => {
    let active = true;

    async function restoreSession() {
      const token = tokenStorage.getAccessToken();
      if (!token) {
        if (active) setIsLoading(false);
        return;
      }

      try {
        const profile = await apiClient.auth.me();
        if (active) {
          setUser(profile);
        }
      } catch {
        if (active) {
          clearLocalSession();
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    }

    void restoreSession();

    const unsubscribe = onUnauthorized(() => {
      if (active) {
        clearLocalSession();
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [clearLocalSession]);

  const login = useCallback(async (credentials: LoginRequest): Promise<User> => {
    const response = await apiClient.auth.login(credentials);
    if (response.user) {
      setUser(response.user);
      return response.user;
    }
    const profile = await apiClient.auth.me();
    setUser(profile);
    return profile;
  }, []);

  const register = useCallback(
    async (payload: RegisterRequest): Promise<string | User> => {
      return apiClient.auth.register(payload);
    },
    [],
  );

  const logout = useCallback(async (): Promise<void> => {
    // Start authenticated sign-out, but never wait on the network to lock the UI.
    const remote = tokenStorage.getAccessToken() ? apiClient.auth.logout() : null;
    clearLocalSession();
    await remote?.catch(() => undefined);
  }, [clearLocalSession]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      isAuthenticated: Boolean(user),
      login,
      register,
      logout,
      clearLocalSession,
      refreshUser,
    }),
    [user, isLoading, login, register, logout, clearLocalSession, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
