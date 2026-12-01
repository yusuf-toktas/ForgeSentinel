import { Plus, X } from 'lucide-react';
import { Switch as RS } from 'radix-ui';
import { cloneElement, isValidElement, useId, useState, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cx } from '../lib/format';
import { useT } from '../lib/i18n';

const control = 'w-full rounded-[var(--radius-control)] border border-line-strong bg-sunken px-3 text-text placeholder:text-faint focus:border-gold focus:outline-none disabled:opacity-60';

export function Field({ label, help, error, children, inline }: { label: string; help?: ReactNode; error?: string; children: ReactNode; inline?: boolean }) {
  const id = useId();
  const child = isValidElement(children) ? cloneElement(children as ReactElement<Record<string, unknown>>, { id, 'aria-describedby': help || error ? `${id}-desc` : undefined, 'aria-invalid': error ? true : undefined }) : children;
  return (
    <div className={cx('min-w-0', inline && 'flex items-start justify-between gap-6')}>
      <div className={cx(inline && 'min-w-0 flex-1')}>
        <label htmlFor={id} className="block font-medium">
          {label}
        </label>
        {(help || error) && (
          <p id={`${id}-desc`} className={cx('mt-0.5 text-sm', error ? 'text-danger' : 'text-muted')}>
            {error ?? help}
          </p>
        )}
      </div>
      <div className={cx(inline ? 'shrink-0 pt-0.5' : 'mt-1.5')}>{child}</div>
    </div>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cx(control, 'h-10', props.className)} />;
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea rows={4} {...props} className={cx(control, 'py-2 leading-relaxed', props.className)} />;
}

export function NumberInput({ value, onChange, min, max, step = 1, suffix, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: number; onChange(v: number): void; min?: number; max?: number; step?: number; suffix?: string }) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="number"
        inputMode="numeric"
        value={Number.isFinite(value) ? value : ''}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const n = e.target.value === '' ? (min ?? 0) : Number(e.target.value);
          onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n)));
        }}
        {...rest}
        className={cx(control, 'num h-10 w-28')}
      />
      {suffix && <span className="text-sm text-muted">{suffix}</span>}
    </div>
  );
}

export function Select({ options, placeholder, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { options: { value: string; label: string; disabled?: boolean }[]; placeholder?: string }) {
  return (
    <select {...props} className={cx(control, 'h-10 pr-8', props.className)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Switch({ checked, onChange, label, disabled, id }: { checked: boolean; onChange(v: boolean): void; label?: string; disabled?: boolean; id?: string }) {
  return (
    <RS.Root
      id={id}
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={label}
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-line-strong bg-sunken transition-colors data-[state=checked]:border-olive data-[state=checked]:bg-olive disabled:opacity-50"
    >
      <RS.Thumb className="block size-[18px] translate-x-[3px] rounded-full bg-text shadow transition-transform data-[state=checked]:translate-x-[22px] data-[state=checked]:bg-[#181b16]" />
    </RS.Root>
  );
}

export function Checkbox({ checked, onChange, label, description }: { checked: boolean; onChange(v: boolean): void; label: string; description?: string }) {
  const id = useId();
  return (
    <div className="flex items-start gap-2.5">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-4 accent-[var(--gold)]" />
      <label htmlFor={id} className="min-w-0">
        <span className="font-medium">{label}</span>
        {description && <span className="block text-sm text-muted">{description}</span>}
      </label>
    </div>
  );
}

export function ColorInput({ value, onChange }: { value: string; onChange(v: string): void }) {
  const t = useT();
  return (
    <div className="flex items-center gap-2">
      <input type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} aria-label={t('Pick a colour')} className="h-10 w-12 cursor-pointer rounded-[var(--radius-control)] border border-line-strong bg-sunken p-1" />
      <input value={value} onChange={(e) => /^#[0-9a-fA-F]{0,6}$/.test(e.target.value) && onChange(e.target.value.toUpperCase())} className={cx(control, 'num h-10 w-28 uppercase')} aria-label={t('Hex colour')} />
    </div>
  );
}

/** Editable list of short strings (domains, keywords, …). */
export function TagInput({ value, onChange, placeholder, max = 500, normalize, id, disabled }: { value: string[]; onChange(v: string[]): void; placeholder?: string; max?: number; normalize?: (s: string) => string; id?: string; disabled?: boolean }) {
  const t = useT();
  const [draft, setDraft] = useState('');
  const add = () => {
    const parts = draft.split(/[\n,]/).map((s) => (normalize ? normalize(s.trim()) : s.trim())).filter(Boolean);
    if (!parts.length) return;
    onChange([...new Set([...value, ...parts])].slice(0, max));
    setDraft('');
  };
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input id={id} disabled={disabled} value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())} className={cx(control, 'h-10')} />
        <button type="button" onClick={add} disabled={disabled} className="inline-flex h-10 items-center gap-1 rounded-[var(--radius-control)] border border-line-strong px-3 hover:bg-raised disabled:opacity-50">
          <Plus aria-hidden className="size-4" />
          {t('Add')}
        </button>
      </div>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={t('Entries')}>
          {value.map((v) => (
            <li key={v} className="inline-flex items-center gap-1 rounded-full border border-line bg-raised py-0.5 pr-1 pl-2.5 text-sm">
              <span className="max-w-[260px] truncate">{v}</span>
              <button type="button" disabled={disabled} onClick={() => onChange(value.filter((x) => x !== v))} className="rounded-full p-0.5 text-faint hover:text-danger" aria-label={t('Remove {item}', { item: v })}>
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-faint">{t('{n} of {max}', { n: value.length, max })}</p>
    </div>
  );
}

/** Fieldset grouping with a heading (visual structure = information). */
export function FormSection({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <fieldset className="grid gap-5 border-t border-line pt-5 first:border-t-0 first:pt-0 md:grid-cols-[minmax(0,240px)_minmax(0,1fr)] md:gap-8">
      <legend className="sr-only">{title}</legend>
      <div>
        <h3 className="font-display text-base font-semibold">{title}</h3>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      <div className="space-y-5">{children}</div>
    </fieldset>
  );
}
