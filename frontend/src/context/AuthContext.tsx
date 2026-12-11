import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { authApi, type LoginPayload, type RegisterPayload } from '@/lib/api/auth.api';
import { notificationsApi } from '@/lib/api/notifications.api';
import {
  refreshAccessToken,
  setAccessToken,
  setOnUnauthorized,
} from '@/lib/api-client';
import type { AgentSummary, AuthMeUser, CompanyWithAgents } from '@/types/api';

export interface OwnedAgentOption extends AgentSummary {
  companyName: string;
  companyId: string;
}

interface AuthContextValue {
  user: AuthMeUser | null;
  companies: CompanyWithAgents[];
  ownedAgents: OwnedAgentOption[];
  unreadCount: number;
  isInitializing: boolean;
  isAuthenticated: boolean;
  login: (payload: LoginPayload) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  refreshUnreadCount: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthMeUser | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isInitializing, setIsInitializing] = useState(true);

  const refreshUnreadCount = useCallback(async () => {
    try {
      const count = await notificationsApi.unreadCount();
      setUnreadCount(count);
    } catch {
      // Non-fatal badge update failure
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    const profile = await authApi.me();
    setUser(profile);
    await refreshUnreadCount();
  }, [refreshUnreadCount]);

  useEffect(() => {
    setOnUnauthorized(() => {
      setUser(null);
      setUnreadCount(0);
    });

    let active = true;
    (async () => {
      try {
        const token = await refreshAccessToken();
        if (token && active) {
          const profile = await authApi.me();
          if (active) {
            setUser(profile);
            const count = await notificationsApi.unreadCount().catch(() => 0);
            if (active) setUnreadCount(count);
          }
        }
      } catch {
        if (active) {
          setAccessToken(null);
          setUser(null);
        }
      } finally {
        if (active) {
          setIsInitializing(false);
        }
      }
    })();

    return () => {
      active = false;
      setOnUnauthorized(null);
    };
  }, []);

  const login = useCallback(
    async (payload: LoginPayload) => {
      const result = await authApi.login(payload);
      setAccessToken(result.accessToken);
      await refreshProfile();
    },
    [refreshProfile]
  );

  const register = useCallback(
    async (payload: RegisterPayload) => {
      const result = await authApi.register(payload);
      setAccessToken(result.accessToken);
      await refreshProfile();
    },
    [refreshProfile]
  );

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      setAccessToken(null);
      setUser(null);
      setUnreadCount(0);
    }
  }, []);

  const companies = useMemo(() => user?.companies ?? [], [user]);

  const ownedAgents = useMemo<OwnedAgentOption[]>(() => {
    return companies.flatMap((company) =>
      (company.agents ?? []).map((agent) => ({
        ...agent,
        companyId: company.id,
        companyName: company.name,
      }))
    );
  }, [companies]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      companies,
      ownedAgents,
      unreadCount,
      isInitializing,
      isAuthenticated: Boolean(user),
      login,
      register,
      logout,
      refreshProfile,
      refreshUnreadCount,
    }),
    [
      user,
      companies,
      ownedAgents,
      unreadCount,
      isInitializing,
      login,
      register,
      logout,
      refreshProfile,
      refreshUnreadCount,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
