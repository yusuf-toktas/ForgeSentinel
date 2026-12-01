import type { MeResponse } from '@forge/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, onApiError, setCsrfToken } from './api';

interface AuthState {
  me: MeResponse | null;
  loading: boolean;
  /** True when the server asked for a fresh Discord login for a sensitive action. */
  reauthNeeded: boolean;
  dismissReauth(): void;
  login(returnTo?: string, reauth?: boolean): void;
  logout(everywhere?: boolean): Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export const loginUrl = (returnTo = window.location.pathname + window.location.search, reauth = false) =>
  `/api/auth/login?${new URLSearchParams({ returnTo, ...(reauth ? { reauth: '1' } : {}) })}`;

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [reauthNeeded, setReauthNeeded] = useState(false);
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api<MeResponse>('GET', '/api/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
  useEffect(() => {
    if (me.data) setCsrfToken(me.data.csrfToken);
  }, [me.data]);
  useEffect(
    () =>
      onApiError((err) => {
        if (err.status === 401) qc.setQueryData(['me'], null);
        if (err.reauth) setReauthNeeded(true);
      }),
    [qc],
  );
  const value: AuthState = {
    me: me.data ?? null,
    loading: me.isLoading,
    reauthNeeded,
    dismissReauth: () => setReauthNeeded(false),
    login: (returnTo, reauth) => {
      window.location.assign(loginUrl(returnTo, reauth));
    },
    logout: async (everywhere = false) => {
      await api('POST', everywhere ? '/api/auth/logout-all' : '/api/auth/logout', {}).catch(() => undefined);
      qc.clear();
      qc.setQueryData(['me'], null);
      window.location.assign('/login');
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('AuthProvider missing');
  return ctx;
}
