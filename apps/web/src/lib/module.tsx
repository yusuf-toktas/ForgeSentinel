import type { ModuleConfig, ModuleKey } from '@forge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, RotateCcw, Save, TriangleAlert, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Drawer } from '../components/dialog';
import { useToast } from '../components/toast';
import { Button, ErrorState, PageSkeleton, Panel, Spinner } from '../components/ui';
import { api, ApiError, get } from './api';
import { fmtRelative } from './format';
import { guildKey, useGuild } from './guild';
import { useI18n } from './i18n';

interface ModuleMeta<T> {
  config: T;
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
  canEdit: boolean;
  warnings: string[];
}

function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function setPath<T>(obj: T, path: string, value: unknown): T {
  const keys = path.split('.');
  const root: any = Array.isArray(obj) ? [...(obj as unknown[])] : { ...(obj as object) };
  let cur = root;
  keys.slice(0, -1).forEach((k) => {
    cur[k] = Array.isArray(cur[k]) ? [...cur[k]] : { ...cur[k] };
    cur = cur[k];
  });
  cur[keys[keys.length - 1]!] = value;
  return root;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Draft/save/discard for one module's settings with optimistic locking (version), server-side
 * validation errors mapped to fields, and access to the revision history.
 */
export function useModuleConfig<K extends ModuleKey>(module: K) {
  const g = useGuild();
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useI18n();
  const key = guildKey(g.guildId, 'module', module);
  const q = useQuery({ queryKey: key, queryFn: () => get<ModuleMeta<ModuleConfig<K>>>(`${g.base}/modules/${module}`) });
  const [draft, setDraft] = useState<ModuleConfig<K> | null>(null);
  const [errors, setErrors] = useState<{ path: string; message: string }[]>([]);
  const dirty = Boolean(draft && q.data && !same(draft, q.data.config));

  useEffect(() => {
    if (q.data && (!draft || !dirty)) setDraft(structuredClone(q.data.config));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data]);

  const save = useMutation({
    mutationFn: (config: ModuleConfig<K>) => api<ModuleMeta<ModuleConfig<K>>>('PUT', `${g.base}/modules/${module}`, { config, version: q.data?.version }),
    onSuccess: (data) => {
      qc.setQueryData(key, data);
      setDraft(structuredClone(data.config));
      setErrors([]);
      toast({ level: 'success', title: t('Changes saved') });
      if (data.warnings.length) toast({ level: 'warning', title: t('Saved with warnings'), body: data.warnings.slice(0, 3).join('\n') });
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setErrors(err.issues);
        if (err.status === 409) {
          toast({ level: 'warning', title: t('Someone else changed these settings'), body: t('Your edits are kept. Reload to compare, or save again to overwrite.') });
          void q.refetch();
        } else if (!err.reauth) toast({ level: 'error', title: t('Could not save'), body: err.message });
      }
    },
  });

  const field = useCallback(
    <V,>(path: string) => ({
      value: getPath(draft, path) as V,
      onChange: (v: V) => setDraft((d) => (d ? setPath(d, path, v) : d)),
      error: errors.find((e) => e.path === path || e.path.startsWith(`${path}.`))?.message,
    }),
    [draft, errors],
  );

  return {
    query: q,
    draft,
    setDraft,
    field,
    dirty,
    errors,
    canEdit: q.data?.canEdit ?? false,
    warnings: q.data?.warnings ?? [],
    save: () => draft && save.mutate(draft),
    saving: save.isPending,
    discard: () => {
      if (q.data) setDraft(structuredClone(q.data.config));
      setErrors([]);
    },
    module,
  };
}

export type ModuleForm<K extends ModuleKey> = ReturnType<typeof useModuleConfig<K>>;

/** Sticky bar with Save / Discard and the revision history (undo after saving). */
export function SaveBar<K extends ModuleKey>({ form }: { form: ModuleForm<K> }) {
  const { t, locale } = useI18n();
  const [historyOpen, setHistoryOpen] = useState(false);
  const meta = form.query.data;
  return (
    <>
      <div className="sticky bottom-0 z-20 mt-8 -mx-4 border-t border-line bg-canvas/95 px-4 py-3 backdrop-blur sm:-mx-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-muted">
            {form.dirty ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-gold-ink">
                <TriangleAlert aria-hidden className="size-4" />
                {t('You have unsaved changes')}
              </span>
            ) : meta?.updatedAt ? (
              t('Last saved {when}', { when: fmtRelative(meta.updatedAt, locale) })
            ) : (
              t('Using default settings')
            )}
            {form.errors.length > 0 && <span className="ml-2 text-danger">{t('{n} field(s) need attention', { n: form.errors.length })}</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            {form.canEdit && (
              <Button variant="quiet" size="sm" icon={History} onClick={() => setHistoryOpen(true)}>
                {t('History')}
              </Button>
            )}
            <Button variant="ghost" icon={Undo2} disabled={!form.dirty} onClick={form.discard}>
              {t('Discard changes')}
            </Button>
            <Button variant="primary" icon={Save} disabled={!form.dirty || !form.canEdit} loading={form.saving} onClick={form.save}>
              {t('Save changes')}
            </Button>
          </div>
        </div>
        {!form.canEdit && <p className="mt-1 text-xs text-faint">{t('You can view these settings but not change them.')}</p>}
      </div>
      {historyOpen && <RevisionHistory form={form} open={historyOpen} onOpenChange={setHistoryOpen} />}
    </>
  );
}

function RevisionHistory<K extends ModuleKey>({ form, open, onOpenChange }: { form: ModuleForm<K>; open: boolean; onOpenChange(v: boolean): void }) {
  const g = useGuild();
  const { t, locale } = useI18n();
  const revisions = useQuery({ queryKey: guildKey(g.guildId, 'module', form.module, 'revisions'), queryFn: () => get<{ id: number; version: number; actorId: string | null; createdAt: string }[]>(`${g.base}/modules/${form.module}/revisions`) });
  const current = form.query.data?.version;
  const load = async (id: number) => {
    const rev = await get<{ config: ModuleConfig<K> }>(`${g.base}/modules/${form.module}/revisions/${id}`);
    form.setDraft(rev.config);
    onOpenChange(false);
  };
  const rows = useMemo(() => revisions.data ?? [], [revisions.data]);
  return (
    <Drawer open={open} onOpenChange={onOpenChange} title={t('Settings history')}>
      <p className="mb-4 text-sm text-muted">{t('Load an earlier version into the editor, review it, then save to restore it.')}</p>
      {revisions.isLoading ? (
        <Spinner />
      ) : (
        <ol className="space-y-2">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line p-3">
              <div>
                <p className="font-medium">
                  {t('Version {n}', { n: r.version })} {r.version === current && <span className="text-sm text-olive-ink">({t('current')})</span>}
                </p>
                <p className="text-sm text-muted">
                  {fmtRelative(r.createdAt, locale)} {r.actorId ? `· ${r.actorId}` : ''}
                </p>
              </div>
              {r.version !== current && (
                <Button size="sm" icon={RotateCcw} onClick={() => load(r.id)}>
                  {t('Load')}
                </Button>
              )}
            </li>
          ))}
          {!rows.length && <p className="text-sm text-muted">{t('No saved versions yet.')}</p>}
        </ol>
      )}
    </Drawer>
  );
}

/** Loading/error handling, reference warnings, a panel and the save bar around a module's settings form. */
export function ModuleSettings<K extends ModuleKey>({ form, children }: { form: ModuleForm<K>; children: (draft: ModuleConfig<K>) => ReactNode }) {
  const { t } = useI18n();
  if (form.query.error) return <ErrorState error={form.query.error} retry={() => void form.query.refetch()} />;
  if (!form.draft) return <PageSkeleton />;
  return (
    <>
      {form.warnings.length > 0 && (
        <div role="status" className="mb-4 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-3 text-sm">
          <p className="font-medium">{t('Some settings point to channels or roles that no longer exist')}</p>
          <ul className="mt-1 list-disc pl-5 text-muted">
            {form.warnings.slice(0, 6).map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <Panel>
        <div className="space-y-6">{children(form.draft)}</div>
      </Panel>
      <SaveBar form={form} />
    </>
  );
}
