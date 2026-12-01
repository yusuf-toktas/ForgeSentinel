import {
  LIMITS,
  VARIABLES,
  embedCharCount,
  fromDiscordJson,
  renderMessage,
  sampleContext,
  toDiscordMessage,
  validateMessage,
  type ComponentAction,
  type Embed,
  type MessageButton,
  type MessagePayload,
  type MessageSelect,
} from '@forge/shared';
import { ArrowDown, ArrowUp, Braces, ChevronDown, ChevronRight, CircleAlert, Copy, FileInput, Plus, Trash2 } from 'lucide-react';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { cx, hexColor } from '../lib/format';
import { useGuild } from '../lib/guild';
import { useI18n } from '../lib/i18n';
import { Dialog } from './dialog';
import { Checkbox, ColorInput, Field, Select, TextArea, TextInput } from './form';
import { RoleSelect } from './pickers';
import { useToast } from './toast';
import { Button, IconButton } from './ui';

const counter = (len: number, max: number) => <span className={cx('num text-xs', len > max ? 'text-danger' : 'text-faint')}>{`${len}/${max}`}</span>;

function Labeled({ label, children, count }: { label: string; children: ReactNode; count?: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center justify-between text-sm font-medium">
        {label}
        {count}
      </span>
      {children}
    </label>
  );
}

function EmbedEditor({ embed, onChange, index, onRemove, onMove, total }: { embed: Embed; onChange(e: Embed): void; index: number; onRemove(): void; onMove(d: -1 | 1): void; total: number }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(index === 0);
  const set = <K extends keyof Embed>(k: K, v: Embed[K]) => onChange({ ...embed, [k]: v === '' ? undefined : v });
  return (
    <div className="rounded-[var(--radius-control)] border border-line" style={{ borderLeft: `4px solid ${embed.color !== undefined ? hexColor(embed.color) : 'var(--line-strong)'}` }}>
      <div className="flex items-center gap-1 px-3 py-2">
        <button type="button" onClick={() => setOpen((v) => !v)} className="flex min-w-0 flex-1 items-center gap-2 text-left font-medium" aria-expanded={open}>
          {open ? <ChevronDown aria-hidden className="size-4" /> : <ChevronRight aria-hidden className="size-4" />}
          {t('Embed {n}', { n: index + 1 })} {embed.title && <span className="truncate font-normal text-muted">· {embed.title}</span>}
        </button>
        <IconButton label={t('Move up')} icon={ArrowUp} disabled={index === 0} onClick={() => onMove(-1)} />
        <IconButton label={t('Move down')} icon={ArrowDown} disabled={index === total - 1} onClick={() => onMove(1)} />
        <IconButton label={t('Remove embed')} icon={Trash2} onClick={onRemove} />
      </div>
      {open && (
        <div className="grid gap-4 border-t border-line p-3 sm:grid-cols-2">
          <Labeled label={t('Title')} count={counter(embed.title?.length ?? 0, LIMITS.embedTitle)}>
            <TextInput value={embed.title ?? ''} onChange={(e) => set('title', e.target.value)} />
          </Labeled>
          <Labeled label={t('Title link')}>
            <TextInput value={embed.url ?? ''} placeholder="https://" onChange={(e) => set('url', e.target.value)} />
          </Labeled>
          <div className="sm:col-span-2">
            <Labeled label={t('Description')} count={counter(embed.description?.length ?? 0, LIMITS.embedDescription)}>
              <TextArea rows={5} value={embed.description ?? ''} onChange={(e) => set('description', e.target.value)} />
            </Labeled>
          </div>
          <Labeled label={t('Colour')}>
            <ColorInput value={embed.color !== undefined ? hexColor(embed.color).toUpperCase() : '#D4A853'} onChange={(v) => /^#[0-9A-F]{6}$/i.test(v) && set('color', Number.parseInt(v.slice(1), 16))} />
          </Labeled>
          <div className="flex items-end pb-2">
            <Checkbox checked={Boolean(embed.timestamp)} onChange={(v) => set('timestamp', v || undefined)} label={t('Show the send time')} />
          </div>
          <Labeled label={t('Author name')} count={counter(embed.author?.name.length ?? 0, LIMITS.embedAuthor)}>
            <TextInput value={embed.author?.name ?? ''} onChange={(e) => set('author', e.target.value ? { ...embed.author, name: e.target.value } : undefined)} />
          </Labeled>
          <Labeled label={t('Author icon URL')}>
            <TextInput value={embed.author?.iconUrl ?? ''} disabled={!embed.author} placeholder="https:// or {user.avatar}" onChange={(e) => embed.author && set('author', { ...embed.author, iconUrl: e.target.value || undefined })} />
          </Labeled>
          <Labeled label={t('Thumbnail URL')}>
            <TextInput value={embed.thumbnailUrl ?? ''} placeholder="https:// or {user.avatar}" onChange={(e) => set('thumbnailUrl', e.target.value)} />
          </Labeled>
          <Labeled label={t('Image URL')}>
            <TextInput value={embed.imageUrl ?? ''} placeholder="https://" onChange={(e) => set('imageUrl', e.target.value)} />
          </Labeled>
          <Labeled label={t('Footer text')} count={counter(embed.footer?.text.length ?? 0, LIMITS.embedFooter)}>
            <TextInput value={embed.footer?.text ?? ''} onChange={(e) => set('footer', e.target.value ? { ...embed.footer, text: e.target.value } : undefined)} />
          </Labeled>
          <Labeled label={t('Footer icon URL')}>
            <TextInput value={embed.footer?.iconUrl ?? ''} disabled={!embed.footer} onChange={(e) => embed.footer && set('footer', { ...embed.footer, iconUrl: e.target.value || undefined })} />
          </Labeled>
          <div className="space-y-2 sm:col-span-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">
                {t('Fields')} <span className="text-faint">({embed.fields.length}/{LIMITS.embedFields})</span>
              </span>
              <Button size="sm" icon={Plus} disabled={embed.fields.length >= LIMITS.embedFields} onClick={() => onChange({ ...embed, fields: [...embed.fields, { name: t('Field name'), value: t('Field value'), inline: false }] })}>
                {t('Add field')}
              </Button>
            </div>
            {embed.fields.map((f, i) => (
              <div key={i} className="grid gap-2 rounded-[var(--radius-control)] bg-raised p-2 sm:grid-cols-[1fr_2fr_auto_auto]">
                <TextInput aria-label={t('Field name')} value={f.name} onChange={(e) => onChange({ ...embed, fields: embed.fields.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                <TextInput aria-label={t('Field value')} value={f.value} onChange={(e) => onChange({ ...embed, fields: embed.fields.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                <Checkbox checked={f.inline} onChange={(v) => onChange({ ...embed, fields: embed.fields.map((x, j) => (j === i ? { ...x, inline: v } : x)) })} label={t('Inline')} />
                <IconButton label={t('Remove field')} icon={Trash2} onClick={() => onChange({ ...embed, fields: embed.fields.filter((_, j) => j !== i) })} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const ACTION_KINDS: ComponentAction['kind'][] = ['link', 'role', 'ticket', 'verify', 'suggest'];

function ButtonEditor({ button, onChange, onRemove }: { button: MessageButton; onChange(b: MessageButton): void; onRemove(): void }) {
  const { t } = useI18n();
  const a = button.action;
  const kindLabel: Record<ComponentAction['kind'], string> = { link: t('Open a link'), role: t('Toggle a role'), ticket: t('Open a ticket'), verify: t('Verify'), suggest: t('New suggestion') };
  return (
    <div className="grid gap-2 rounded-[var(--radius-control)] bg-raised p-2 sm:grid-cols-2 lg:grid-cols-[1fr_6rem_9rem_10rem_1.5fr_auto]">
      <TextInput aria-label={t('Button label')} value={button.label ?? ''} placeholder={t('Label')} onChange={(e) => onChange({ ...button, label: e.target.value || undefined })} />
      <TextInput aria-label={t('Emoji')} value={button.emoji ?? ''} placeholder="🎉" onChange={(e) => onChange({ ...button, emoji: e.target.value || undefined })} />
      <Select aria-label={t('Style')} value={button.style} disabled={a.kind === 'link'} onChange={(e) => onChange({ ...button, style: e.target.value as MessageButton['style'] })} options={['primary', 'secondary', 'success', 'danger'].map((s) => ({ value: s, label: t(s.charAt(0).toUpperCase() + s.slice(1)) }))} />
      <Select
        aria-label={t('Action')}
        value={a.kind}
        onChange={(e) => {
          const kind = e.target.value as ComponentAction['kind'];
          const action: ComponentAction = kind === 'link' ? { kind, url: 'https://' } : kind === 'role' ? { kind, roleId: '', mode: 'toggle' } : kind === 'ticket' ? { kind, category: 'general' } : { kind };
          onChange({ ...button, action });
        }}
        options={ACTION_KINDS.map((k) => ({ value: k, label: kindLabel[k] }))}
      />
      <div>
        {a.kind === 'link' && <TextInput aria-label={t('Link')} value={a.url} onChange={(e) => onChange({ ...button, action: { ...a, url: e.target.value } })} />}
        {a.kind === 'role' && <RoleSelect value={a.roleId || null} filter="assignable" onChange={(v) => onChange({ ...button, action: { ...a, roleId: v ?? '' } })} allowNone={false} />}
        {a.kind === 'ticket' && <TextInput aria-label={t('Ticket category key')} value={a.category} onChange={(e) => onChange({ ...button, action: { ...a, category: e.target.value } })} />}
      </div>
      <IconButton label={t('Remove button')} icon={Trash2} onClick={onRemove} />
    </div>
  );
}

function SelectEditor({ select, onChange, onRemove }: { select: MessageSelect; onChange(s: MessageSelect): void; onRemove(): void }) {
  const { t } = useI18n();
  return (
    <div className="space-y-2 rounded-[var(--radius-control)] bg-raised p-2">
      <div className="flex flex-wrap items-center gap-2">
        <TextInput className="flex-1" aria-label={t('Placeholder')} value={select.placeholder ?? ''} placeholder={t('Placeholder')} onChange={(e) => onChange({ ...select, placeholder: e.target.value || undefined })} />
        <label className="flex items-center gap-1 text-sm">
          {t('Max picks')}
          <input type="number" min={1} max={25} value={select.maxValues} onChange={(e) => onChange({ ...select, maxValues: Math.max(1, Math.min(25, Number(e.target.value))) })} className="h-10 w-16 rounded-[var(--radius-control)] border border-line-strong bg-sunken px-2" />
        </label>
        <IconButton label={t('Remove menu')} icon={Trash2} onClick={onRemove} />
      </div>
      {select.options.map((o, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-[1fr_5rem_1fr_auto]">
          <TextInput aria-label={t('Option label')} value={o.label} onChange={(e) => onChange({ ...select, options: select.options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
          <TextInput aria-label={t('Emoji')} value={o.emoji ?? ''} onChange={(e) => onChange({ ...select, options: select.options.map((x, j) => (j === i ? { ...x, emoji: e.target.value || undefined } : x)) })} />
          <RoleSelect value={o.roleId || null} filter="assignable" allowNone={false} onChange={(v) => onChange({ ...select, options: select.options.map((x, j) => (j === i ? { ...x, roleId: v ?? '' } : x)) })} />
          <IconButton label={t('Remove option')} icon={Trash2} disabled={select.options.length <= 1} onClick={() => onChange({ ...select, options: select.options.filter((_, j) => j !== i), maxValues: Math.min(select.maxValues, select.options.length - 1) })} />
        </div>
      ))}
      <Button size="sm" icon={Plus} disabled={select.options.length >= 25} onClick={() => onChange({ ...select, options: [...select.options, { label: t('Option'), roleId: '' }] })}>
        {t('Add option')}
      </Button>
    </div>
  );
}

/** Tiny, safe markdown for previews: bold, italic, inline code, mentions — React nodes only. */
function Md({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|<[@#][&!]?\d+>|\n)/g);
  return (
    <>
      {parts.map((p, i) => {
        if (p === '\n') return <br key={i} />;
        if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
        if (/^\*[^*]+\*$/.test(p)) return <em key={i}>{p.slice(1, -1)}</em>;
        if (/^`[^`]+`$/.test(p)) return <code key={i} className="rounded bg-black/30 px-1 text-[0.85em]">{p.slice(1, -1)}</code>;
        if (/^<[@#][&!]?\d+>$/.test(p)) return <span key={i} className="rounded bg-[#5865f2]/30 px-0.5 text-[#c9cdfb]">{p.startsWith('<#') ? '#channel' : '@mention'}</span>;
        return <Fragment key={i}>{p}</Fragment>;
      })}
    </>
  );
}

/** Approximation of Discord's dark theme so previews look like the real message. */
export function DiscordPreview({ payload, author = 'Forge Sentinel', vars }: { payload: MessagePayload; author?: string; vars?: Record<string, string | number | undefined> }) {
  const rendered = useMemo(() => renderMessage(payload, { ...sampleContext(), ...vars }), [payload, vars]);
  const styleColor = { primary: '#5865f2', secondary: '#4e5058', success: '#248046', danger: '#da373c' };
  return (
    <div className="rounded-[var(--radius-panel)] bg-[#313338] p-4 text-[15px] leading-snug text-[#dbdee1]" style={{ fontFamily: 'gg sans, Barlow, system-ui, sans-serif' }}>
      <div className="flex gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#181b16]">
          <svg viewBox="0 0 64 64" className="size-6" aria-hidden>
            <path d="M32 9 51 16v14c0 12.5-8.1 21.4-19 25-10.9-3.6-19-12.5-19-25V16z" fill="none" stroke="#D4A853" strokeWidth="5" />
          </svg>
        </div>
        <div className="min-w-0 flex-1">
          <p>
            <span className="font-medium text-white">{author}</span> <span className="ml-1 rounded bg-[#5865f2] px-1 text-[10px] font-semibold text-white">APP</span>
          </p>
          {rendered.content && (
            <p className="mt-0.5 break-words whitespace-pre-wrap">
              <Md text={rendered.content} />
            </p>
          )}
          {rendered.embeds.map((e, i) => (
            <div key={i} className="mt-2 max-w-[520px] rounded border-l-4 bg-[#2b2d31] p-3" style={{ borderLeftColor: e.color !== undefined ? hexColor(e.color) : '#1e1f22' }}>
              <div className="flex gap-3">
                <div className="min-w-0 flex-1">
                  {e.author && <p className="mb-1 text-sm font-medium text-white">{e.author.name}</p>}
                  {e.title && <p className={cx('font-semibold', e.url ? 'text-[#00a8fc]' : 'text-white')}>{e.title}</p>}
                  {e.description && (
                    <p className="mt-1 text-sm break-words whitespace-pre-wrap">
                      <Md text={e.description} />
                    </p>
                  )}
                  {e.fields.length > 0 && (
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {e.fields.map((f, j) => (
                        <div key={j} className={f.inline ? 'col-span-1' : 'col-span-3'}>
                          <p className="text-sm font-semibold text-white">{f.name}</p>
                          <p className="text-sm whitespace-pre-wrap">
                            <Md text={f.value} />
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                {e.thumbnailUrl?.startsWith('https://') && <img src={e.thumbnailUrl} alt="" className="size-16 shrink-0 rounded object-cover" />}
              </div>
              {e.imageUrl?.startsWith('https://') && <img src={e.imageUrl} alt="" className="mt-3 max-h-64 rounded object-cover" />}
              {e.imageUrl?.startsWith('attachment://') && <div className="mt-3 flex h-24 items-center justify-center rounded bg-black/20 text-xs text-[#949ba4]">{e.imageUrl}</div>}
              {(e.footer || e.timestamp) && (
                <p className="mt-2 text-xs text-[#949ba4]">
                  {e.footer?.text}
                  {e.footer && e.timestamp ? ' • ' : ''}
                  {e.timestamp ? new Date().toLocaleString() : ''}
                </p>
              )}
            </div>
          ))}
          {rendered.rows.map((row, i) => (
            <div key={i} className="mt-2 flex flex-wrap gap-2">
              {row.components.map((c, j) =>
                c.type === 'select' ? (
                  <div key={j} className="flex h-10 w-full max-w-[400px] items-center justify-between rounded bg-[#1e1f22] px-3 text-sm text-[#949ba4]">
                    {c.placeholder ?? 'Make a selection'} <ChevronDown aria-hidden className="size-4" />
                  </div>
                ) : (
                  <span key={j} className="inline-flex h-8 items-center gap-1.5 rounded px-4 text-sm font-medium text-white" style={{ background: c.action.kind === 'link' ? styleColor.secondary : styleColor[c.style] }}>
                    {c.emoji} {c.label}
                  </span>
                ),
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Full message editor (content, embeds, buttons, role menus) with live validation against
 * Discord limits. `allowComponents` hides the components section where actions make no sense.
 */
export function MessageEditor({ value, onChange, allowComponents = true, compact }: { value: MessagePayload; onChange(v: MessagePayload): void; allowComponents?: boolean; compact?: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const g = useGuild();
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const issues = useMemo(() => validateMessage(value), [value]);
  const total = value.embeds.reduce((n, e) => n + embedCharCount(e), 0);
  void g;

  const exportJson = async () => {
    const body = toDiscordMessage(value, () => null);
    await navigator.clipboard.writeText(JSON.stringify({ content: body.content, embeds: body.embeds, components: body.components }, null, 2));
    toast({ level: 'success', title: t('Message JSON copied') });
  };

  return (
    <div className="space-y-4">
      {!compact && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon={FileInput} onClick={() => setImportOpen(true)}>
            {t('Import JSON')}
          </Button>
          <Button size="sm" icon={Copy} onClick={() => void exportJson()}>
            {t('Copy JSON')}
          </Button>
        </div>
      )}
      <Labeled label={t('Message text')} count={counter(value.content.length, LIMITS.messageContent)}>
        <TextArea rows={compact ? 3 : 4} value={value.content} onChange={(e) => onChange({ ...value, content: e.target.value })} />
      </Labeled>
      <details className="text-sm">
        <summary className="inline-flex cursor-pointer items-center gap-1 text-muted hover:text-text">
          <Braces aria-hidden className="size-4" />
          {t('Variables you can use')}
        </summary>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {VARIABLES.map((v) => (
            <button key={v.key} type="button" onClick={() => onChange({ ...value, content: `${value.content}{${v.key}}` })} className="rounded-full border border-line bg-raised px-2 py-0.5 text-xs hover:border-gold" title={v.example}>
              {`{${v.key}}`}
            </button>
          ))}
        </div>
      </details>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-medium">
            {t('Embeds')} <span className="text-sm text-faint">({value.embeds.length}/{LIMITS.embedsPerMessage})</span> {counter(total, LIMITS.embedTotal)}
          </span>
          <Button size="sm" icon={Plus} disabled={value.embeds.length >= LIMITS.embedsPerMessage} onClick={() => onChange({ ...value, embeds: [...value.embeds, { title: t('New embed'), color: 0xd4a853, fields: [] }] })}>
            {t('Add embed')}
          </Button>
        </div>
        {value.embeds.map((e, i) => (
          <EmbedEditor
            key={i}
            embed={e}
            index={i}
            total={value.embeds.length}
            onChange={(ne) => onChange({ ...value, embeds: value.embeds.map((x, j) => (j === i ? ne : x)) })}
            onRemove={() => onChange({ ...value, embeds: value.embeds.filter((_, j) => j !== i) })}
            onMove={(d) => {
              const list = [...value.embeds];
              const [item] = list.splice(i, 1);
              list.splice(i + d, 0, item!);
              onChange({ ...value, embeds: list });
            }}
          />
        ))}
      </div>
      {allowComponents && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {t('Buttons and menus')} <span className="text-sm text-faint">({value.rows.length}/{LIMITS.actionRows} {t('rows')})</span>
            </span>
            <div className="flex gap-2">
              <Button size="sm" icon={Plus} disabled={value.rows.length >= LIMITS.actionRows} onClick={() => onChange({ ...value, rows: [...value.rows, { components: [{ type: 'button', label: t('Button'), style: 'secondary', action: { kind: 'link', url: 'https://' } }] }] })}>
                {t('Add button row')}
              </Button>
              <Button size="sm" icon={Plus} disabled={value.rows.length >= LIMITS.actionRows} onClick={() => onChange({ ...value, rows: [...value.rows, { components: [{ type: 'select', minValues: 0, maxValues: 1, options: [{ label: t('Option'), roleId: '' }] }] }] })}>
                {t('Add role menu')}
              </Button>
            </div>
          </div>
          {value.rows.map((row, r) => (
            <div key={r} className="space-y-2 rounded-[var(--radius-control)] border border-dashed border-line-strong p-2">
              {row.components.map((c, i) =>
                c.type === 'select' ? (
                  <SelectEditor key={i} select={c} onChange={(ns) => onChange({ ...value, rows: value.rows.map((x, j) => (j === r ? { components: [ns] } : x)) })} onRemove={() => onChange({ ...value, rows: value.rows.filter((_, j) => j !== r) })} />
                ) : (
                  <ButtonEditor
                    key={i}
                    button={c}
                    onChange={(nb) => onChange({ ...value, rows: value.rows.map((x, j) => (j === r ? { components: x.components.map((y, k) => (k === i ? nb : y)) } : x)) })}
                    onRemove={() => {
                      const comps = row.components.filter((_, k) => k !== i);
                      onChange({ ...value, rows: comps.length ? value.rows.map((x, j) => (j === r ? { components: comps } : x)) : value.rows.filter((_, j) => j !== r) });
                    }}
                  />
                ),
              )}
              {row.components[0]?.type === 'button' && row.components.length < LIMITS.buttonsPerRow && (
                <Button size="sm" variant="quiet" icon={Plus} onClick={() => onChange({ ...value, rows: value.rows.map((x, j) => (j === r ? { components: [...x.components, { type: 'button', label: t('Button'), style: 'secondary', action: { kind: 'link', url: 'https://' } }] } : x)) })}>
                  {t('Add button to this row')}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {issues.length > 0 && (
        <div role="alert" className="rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-3 text-sm">
          <p className="mb-1 flex items-center gap-1.5 font-semibold text-danger">
            <CircleAlert aria-hidden className="size-4" />
            {t('Fix these before saving')}
          </p>
          <ul className="list-disc pl-5">
            {issues.map((i, k) => (
              <li key={k}>
                <span className="text-muted">{i.path}</span> {i.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Dialog
        open={importOpen}
        onOpenChange={setImportOpen}
        title={t('Import message JSON')}
        description={t('Paste Discord message JSON (content, embeds, link buttons).')}
        footer={
          <Button
            variant="primary"
            onClick={() => {
              try {
                onChange(fromDiscordJson(JSON.parse(importText)));
                setImportOpen(false);
                setImportText('');
              } catch (err) {
                toast({ level: 'error', title: t('That JSON could not be imported'), body: (err as Error).message.slice(0, 300) });
              }
            }}
          >
            {t('Import')}
          </Button>
        }
      >
        <Field label={t('JSON')}>
          <TextArea rows={12} value={importText} onChange={(e) => setImportText(e.target.value)} className="font-mono text-sm" />
        </Field>
      </Dialog>
    </div>
  );
}

export const emptyPayload = (): MessagePayload => ({ content: '', embeds: [], rows: [] });
