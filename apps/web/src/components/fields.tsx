import type { ReactNode } from 'react';
import { Field, NumberInput, Select, Switch, TagInput, TextArea, TextInput } from './form';
import { ChannelMulti, ChannelSelect, RoleMulti, RoleSelect } from './pickers';

/** Anything with draft-bound fields: module settings forms (lib/module) and local drafts. */
export interface Bindable {
  field<V>(path: string): { value: V; onChange(v: V): void; error?: string };
  canEdit: boolean;
}

interface Base {
  form: Bindable;
  path: string;
  label: string;
  help?: ReactNode;
}

type ChannelKind = 'text' | 'voice' | 'forum' | 'category' | 'textOrForum' | 'any';

export function SwitchField({ form, path, label, help }: Base) {
  const f = form.field<boolean>(path);
  return (
    <Field label={label} help={help} error={f.error} inline>
      <Switch checked={Boolean(f.value)} onChange={f.onChange} disabled={!form.canEdit} />
    </Field>
  );
}

export function NumberField({ form, path, label, help, min, max, step, suffix }: Base & { min?: number; max?: number; step?: number; suffix?: string }) {
  const f = form.field<number>(path);
  return (
    <Field label={label} help={help} error={f.error}>
      <NumberInput value={f.value} onChange={f.onChange} min={min} max={max} step={step} suffix={suffix} disabled={!form.canEdit} />
    </Field>
  );
}

export function SelectField({ form, path, label, help, options }: Base & { options: { value: string; label: string }[] }) {
  const f = form.field<string>(path);
  return (
    <Field label={label} help={help} error={f.error}>
      <Select value={f.value} onChange={(e) => f.onChange(e.target.value)} options={options} disabled={!form.canEdit} />
    </Field>
  );
}

export function TextField({ form, path, label, help, maxLength, placeholder, multiline }: Base & { maxLength?: number; placeholder?: string; multiline?: boolean }) {
  const f = form.field<string>(path);
  return (
    <Field label={label} help={help} error={f.error}>
      {multiline ? (
        <TextArea value={f.value ?? ''} maxLength={maxLength} placeholder={placeholder} onChange={(e) => f.onChange(e.target.value)} disabled={!form.canEdit} rows={3} />
      ) : (
        <TextInput value={f.value ?? ''} maxLength={maxLength} placeholder={placeholder} onChange={(e) => f.onChange(e.target.value)} disabled={!form.canEdit} />
      )}
    </Field>
  );
}

export function ChannelField({ form, path, label, help, kind }: Base & { kind?: ChannelKind }) {
  const f = form.field<string | null>(path);
  return (
    <Field label={label} help={help} error={f.error}>
      <ChannelSelect value={f.value} onChange={f.onChange} kind={kind} />
    </Field>
  );
}

export function ChannelsField({ form, path, label, help, kind }: Base & { kind?: ChannelKind }) {
  const f = form.field<string[]>(path);
  return (
    <Field label={label} help={help} error={f.error}>
      <ChannelMulti value={f.value ?? []} onChange={f.onChange} kind={kind} />
    </Field>
  );
}

export function RoleField({ form, path, label, help, assignable }: Base & { assignable?: boolean }) {
  const f = form.field<string | null>(path);
  return (
    <Field label={label} help={help} error={f.error}>
      <RoleSelect value={f.value} onChange={f.onChange} filter={assignable ? 'assignable' : 'all'} />
    </Field>
  );
}

export function RolesField({ form, path, label, help, assignable }: Base & { assignable?: boolean }) {
  const f = form.field<string[]>(path);
  return (
    <Field label={label} help={help} error={f.error}>
      <RoleMulti value={f.value ?? []} onChange={f.onChange} filter={assignable ? 'assignable' : 'all'} />
    </Field>
  );
}

export function TagsField({ form, path, label, help, placeholder, max, normalize }: Base & { placeholder?: string; max?: number; normalize?: (s: string) => string }) {
  const f = form.field<string[]>(path);
  return (
    <Field label={label} help={help} error={f.error}>
      <TagInput value={f.value ?? []} onChange={f.onChange} placeholder={placeholder} max={max} normalize={normalize} disabled={!form.canEdit} />
    </Field>
  );
}

/** Lower-cases and strips scheme/path so "https://www.Example.com/x" becomes "example.com". */
export const normalizeDomain = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/^www\./, '');
