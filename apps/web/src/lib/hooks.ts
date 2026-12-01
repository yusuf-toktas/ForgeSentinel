import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { useToast } from '../components/toast';
import { api, ApiError, get } from './api';
import { guildKey, useGuild } from './guild';
import { useT } from './i18n';

/** GET a guild-scoped resource. `area` groups cache keys so live events can invalidate them. */
export function useGuildGet<T>(area: string, path: string, opts: Partial<UseQueryOptions<T>> = {}) {
  const g = useGuild();
  return useQuery<T>({ queryKey: guildKey(g.guildId, area, path), queryFn: () => get<T>(`${g.base}${path}`), ...opts });
}

/** Guild-scoped mutation with success toast, error toast and cache invalidation. */
export function useGuildAction<V = void, R = unknown>(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string | ((vars: V) => string),
  opts: { invalidate?: string[]; success?: string | ((res: R) => string); body?: (vars: V) => unknown; onSuccess?: (res: R, vars: V) => void; silent?: boolean } = {},
) {
  const g = useGuild();
  const qc = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation<R, Error, V>({
    mutationFn: (vars) => api<R>(method, `${g.base}${typeof path === 'function' ? path(vars) : path}`, opts.body ? opts.body(vars) : method === 'DELETE' ? undefined : (vars ?? {})),
    onSuccess: (res, vars) => {
      for (const area of opts.invalidate ?? []) void qc.invalidateQueries({ queryKey: guildKey(g.guildId, area) });
      if (opts.success) toast({ level: 'success', title: typeof opts.success === 'function' ? opts.success(res) : opts.success });
      opts.onSuccess?.(res, vars);
    },
    onError: (err) => {
      if (opts.silent || (err instanceof ApiError && err.reauth)) return;
      const issues = err instanceof ApiError && err.issues.length ? err.issues.slice(0, 4).map((i) => `${i.path ? `${i.path}: ` : ''}${i.message}`).join('\n') : undefined;
      toast({ level: 'error', title: err.message || t('Something went wrong.'), body: issues });
    },
  });
}

/** Read/write filters in the URL query string (shareable, survives reloads). */
export function useQueryState<K extends string>(initial: Record<K, string>) {
  const [params, setParams] = useSearchParams();
  // Callers pass a fresh object literal each render; key the memo on its content.
  const frozen = JSON.stringify(initial);
  const defaults = useMemo(() => JSON.parse(frozen) as Record<string, string>, [frozen]);
  const values = Object.fromEntries(Object.entries(defaults).map(([k, d]) => [k, params.get(k) ?? d])) as Record<K, string>;
  const set = useCallback(
    (patch: Partial<Record<K, string | number | null>>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(patch) as [string, string | number | null][]) {
            if (v === null || v === '' || String(v) === defaults[k]) next.delete(k);
            else next.set(k, String(v));
          }
          if (!('page' in patch)) next.delete('page');
          return next;
        },
        { replace: true },
      );
    },
    [setParams, defaults],
  );
  return [values, set] as const;
}

export const qs = (params: Record<string, string | number | undefined | null>) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '') as [string, string][]).toString();
  return s ? `?${s}` : '';
};
