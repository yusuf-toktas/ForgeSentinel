import { TriangleAlert, X } from 'lucide-react';
import { useMemo } from 'react';
import { hexColor } from '../lib/format';
import { useGuild } from '../lib/guild';
import { useT } from '../lib/i18n';
import { Select } from './form';

const TEXT_TYPES = [0, 5];
type ChannelKind = 'text' | 'voice' | 'forum' | 'category' | 'textOrForum' | 'any';
const KIND_TYPES: Record<ChannelKind, number[] | null> = { text: TEXT_TYPES, voice: [2, 13], forum: [15], category: [4], textOrForum: [0, 5, 15], any: null };

function useChannelOptions(kind: ChannelKind) {
  const g = useGuild();
  return useMemo(() => {
    const cats = new Map(g.channels.filter((c) => c.type === 4).map((c) => [c.id, c.name]));
    const allowed = KIND_TYPES[kind];
    return g.channels
      .filter((c) => (allowed ? allowed.includes(c.type) : true))
      .map((c) => ({ value: c.id, label: `${c.type === 4 ? '' : '#'}${c.name}${c.parentId && cats.get(c.parentId) ? `  (${cats.get(c.parentId)})` : ''}` }));
  }, [g.channels, kind]);
}

export function ChannelSelect({ value, onChange, kind = 'text', id, allowNone = true, label }: { value: string | null; onChange(v: string | null): void; kind?: ChannelKind; id?: string; allowNone?: boolean; label?: string }) {
  const t = useT();
  const options = useChannelOptions(kind);
  // Inside a <Field> the visible label names the control; standalone pickers get their own name.
  return <Select id={id} aria-label={id ? undefined : (label ?? t('Channel'))} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} options={options} placeholder={allowNone ? t('None') : undefined} />;
}

export function ChannelMulti({ value, onChange, kind = 'text', id, label }: { value: string[]; onChange(v: string[]): void; kind?: ChannelKind; id?: string; label?: string }) {
  const t = useT();
  const g = useGuild();
  const options = useChannelOptions(kind).filter((o) => !value.includes(o.value));
  return (
    <div className="space-y-2">
      <Select id={id} aria-label={id ? undefined : (label ?? t('Add a channel'))} value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])} options={options} placeholder={t('Add a channel…')} />
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((cid) => (
            <li key={cid} className="inline-flex items-center gap-1 rounded-full border border-line bg-raised py-0.5 pr-1 pl-2.5 text-sm">
              #{g.channelName(cid)}
              <button type="button" onClick={() => onChange(value.filter((x) => x !== cid))} className="rounded-full p-0.5 text-faint hover:text-danger" aria-label={t('Remove {item}', { item: g.channelName(cid) })}>
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Roles the bot can hand out safely: not managed, below the bot, no privileged permissions. */
export const assignable = (r: { managed: boolean; botCanManage: boolean; dangerous: boolean }) => !r.managed && r.botCanManage && !r.dangerous;

function useRoleOptions(filter?: 'assignable' | 'all') {
  const g = useGuild();
  const t = useT();
  return useMemo(
    () =>
      g.roles
        .filter((r) => r.id !== g.guildId)
        .map((r) => ({
          value: r.id,
          label: `${r.name}${r.managed ? ` (${t('integration')})` : r.dangerous ? ` (${t('privileged')})` : !r.botCanManage ? ` (${t('above the bot')})` : ''}`,
          disabled: filter === 'assignable' ? !assignable(r) : false,
        })),
    [g.roles, g.guildId, filter, t],
  );
}

export function RoleSelect({ value, onChange, filter = 'all', id, allowNone = true, label }: { value: string | null; onChange(v: string | null): void; filter?: 'assignable' | 'all'; id?: string; allowNone?: boolean; label?: string }) {
  const t = useT();
  const options = useRoleOptions(filter);
  return <Select id={id} aria-label={id ? undefined : (label ?? t('Role'))} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} options={options} placeholder={allowNone ? t('None') : undefined} />;
}

export function RoleChip({ id, onRemove }: { id: string; onRemove?: () => void }) {
  const g = useGuild();
  const t = useT();
  const role = g.roles.find((r) => r.id === id);
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-raised py-0.5 pr-1 pl-2 text-sm">
      <span aria-hidden className="size-2.5 rounded-full" style={{ background: role?.color ? hexColor(role.color) : 'var(--faint)' }} />
      {role?.name ?? id}
      {role?.dangerous && <TriangleAlert aria-label={t('privileged')} className="size-3.5 text-warn" />}
      {onRemove && (
        <button type="button" onClick={onRemove} className="rounded-full p-0.5 text-faint hover:text-danger" aria-label={t('Remove {item}', { item: role?.name ?? id })}>
          <X className="size-3.5" />
        </button>
      )}
    </span>
  );
}

export function RoleMulti({ value, onChange, filter = 'all', id, label }: { value: string[]; onChange(v: string[]): void; filter?: 'assignable' | 'all'; id?: string; label?: string }) {
  const t = useT();
  const options = useRoleOptions(filter).filter((o) => !value.includes(o.value));
  return (
    <div className="space-y-2">
      <Select id={id} aria-label={id ? undefined : (label ?? t('Add a role'))} value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])} options={options} placeholder={t('Add a role…')} />
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((rid) => (
            <RoleChip key={rid} id={rid} onRemove={() => onChange(value.filter((x) => x !== rid))} />
          ))}
        </div>
      )}
    </div>
  );
}
