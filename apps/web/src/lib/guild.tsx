import type { DashboardPermission, GuildContext } from '@forge/shared';
import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useParams } from 'react-router';
import { get } from './api';
import { useLive } from './live';

export interface GuildApi extends GuildContext {
  guildId: string;
  can(p: DashboardPermission): boolean;
  channelName(id: string | null | undefined): string;
  roleName(id: string | null | undefined): string;
  /** Prefix for this guild's API routes. */
  base: string;
}

const Ctx = createContext<GuildApi | null>(null);

export const guildKey = (guildId: string, ...parts: unknown[]) => ['g', guildId, ...parts];

export function useGuildContextQuery(guildId: string | undefined) {
  return useQuery({ queryKey: guildKey(guildId ?? '', 'context'), queryFn: () => get<GuildContext>(`/api/guilds/${guildId}/context`), enabled: Boolean(guildId), staleTime: 30_000, retry: false });
}

export function GuildProvider({ children, fallback }: { children: ReactNode; fallback: (state: 'loading' | 'error', error?: unknown) => ReactNode }) {
  const { guildId } = useParams();
  const live = useLive();
  const q = useGuildContextQuery(guildId);
  useEffect(() => {
    live.subscribe(guildId ?? null);
    return () => live.subscribe(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guildId]);
  const value = useMemo<GuildApi | null>(() => {
    if (!q.data || !guildId) return null;
    const perms = new Set(q.data.me.permissions);
    const channels = new Map(q.data.channels.map((c) => [c.id, c.name]));
    const roles = new Map(q.data.roles.map((r) => [r.id, r.name]));
    return {
      ...q.data,
      guildId,
      base: `/api/guilds/${guildId}`,
      can: (p) => perms.has(p),
      channelName: (id) => (id ? (channels.get(id) ?? id) : '—'),
      roleName: (id) => (id ? (roles.get(id) ?? id) : '—'),
    };
  }, [q.data, guildId]);
  if (q.isLoading) return <>{fallback('loading')}</>;
  if (!value) return <>{fallback('error', q.error)}</>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useGuild(): GuildApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('GuildProvider missing');
  return ctx;
}
