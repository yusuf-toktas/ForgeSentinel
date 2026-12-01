import { CircleAlert, LoaderCircle, RefreshCw } from 'lucide-react';
import { Tooltip as RT } from 'radix-ui';
import { forwardRef, useState, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from 'react';
import { ApiError } from '../lib/api';
import { cx } from '../lib/format';
import { useT } from '../lib/i18n';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'quiet';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-gold text-on-gold hover:brightness-105 active:brightness-95 font-semibold',
  secondary: 'bg-surface text-text border border-line-strong hover:bg-raised',
  ghost: 'text-text hover:bg-raised',
  danger: 'bg-danger text-white hover:brightness-110 font-semibold',
  quiet: 'text-muted hover:text-text hover:bg-raised',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'sm' | 'md';
  icon?: ComponentType<{ className?: string }>;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'secondary', size = 'md', icon: Icon, loading, className, children, disabled, type = 'button', ...rest }, ref) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-[var(--radius-control)] whitespace-nowrap transition-[background-color,filter,color] disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-8 px-3 text-sm' : 'h-10 px-4',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : Icon ? <Icon aria-hidden className="size-4" /> : null}
      {children}
    </button>
  );
});

export function IconButton({ label, icon: Icon, className, ...rest }: Omit<ButtonProps, 'children'> & { label: string; icon: ComponentType<{ className?: string }> }) {
  return (
    <Tip label={label}>
      <button type="button" aria-label={label} className={cx('inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] text-muted transition-colors hover:bg-raised hover:text-text disabled:opacity-40', className)} {...rest}>
        <Icon aria-hidden className="size-[18px]" />
      </button>
    </Tip>
  );
}

export function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <RT.Root delayDuration={300}>
      <RT.Trigger asChild>{children}</RT.Trigger>
      <RT.Portal>
        <RT.Content sideOffset={6} className="z-[70] max-w-xs rounded-md bg-text px-2 py-1 text-xs text-canvas">
          {label}
        </RT.Content>
      </RT.Portal>
    </RT.Root>
  );
}

export function Panel({ title, description, actions, children, className, tone }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; tone?: 'danger' }) {
  return (
    <section className={cx('rounded-[var(--radius-panel)] border bg-surface', tone === 'danger' ? 'border-danger/40' : 'border-line', className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            {title && <h2 className="text-lg font-semibold">{title}</h2>}
            {description && <p className="mt-0.5 max-w-prose text-sm text-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      {children !== undefined && <div className="p-5">{children}</div>}
    </section>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[1.9rem] font-semibold">{title}</h1>
        {description && <p className="mt-1 max-w-[70ch] text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

type Tone = 'neutral' | 'gold' | 'olive' | 'danger' | 'warn' | 'info';
const TONES: Record<Tone, string> = {
  neutral: 'bg-raised text-muted border-line',
  gold: 'bg-gold-soft text-gold-ink border-transparent',
  olive: 'bg-olive-soft text-olive-ink border-transparent',
  danger: 'bg-danger-soft text-danger border-transparent',
  warn: 'bg-warn-soft text-warn border-transparent',
  info: 'bg-info-soft text-info border-transparent',
};

export function Badge({ tone = 'neutral', children, icon: Icon }: { tone?: Tone; children: ReactNode; icon?: ComponentType<{ className?: string }> }) {
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap', TONES[tone])}>
      {Icon && <Icon aria-hidden className="size-3.5" />}
      {children}
    </span>
  );
}

export function Spinner({ label }: { label?: string }) {
  const t = useT();
  return (
    <div role="status" className="flex items-center gap-2 text-muted">
      <LoaderCircle aria-hidden className="size-5 animate-spin" />
      <span>{label ?? t('Loading…')}</span>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx('animate-pulse rounded-md bg-raised', className)} />;
}

export function PageSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <Skeleton className="h-9 w-64" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

export function EmptyState({ icon: Icon, title, body, action }: { icon: ComponentType<{ className?: string }>; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <div className="rounded-full bg-raised p-3 text-faint">
        <Icon aria-hidden className="size-6" />
      </div>
      <div>
        <p className="font-semibold">{title}</p>
        {body && <p className="mx-auto mt-1 max-w-md text-sm text-muted">{body}</p>}
      </div>
      {action}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const t = useT();
  const message = error instanceof ApiError ? error.message : error instanceof Error ? error.message : t('Something went wrong.');
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-[var(--radius-panel)] border border-danger/40 bg-danger-soft p-5">
      <div className="flex items-center gap-2 font-semibold text-danger">
        <CircleAlert aria-hidden className="size-5" />
        {t('Could not load this data')}
      </div>
      <p className="text-sm">{message}</p>
      {retry && (
        <Button size="sm" icon={RefreshCw} onClick={retry}>
          {t('Try again')}
        </Button>
      )}
    </div>
  );
}

/** Small status dot + label (state is always written, never colour-only). */
export function StatusDot({ tone, label }: { tone: Tone; label: string }) {
  const dot = { neutral: 'bg-faint', gold: 'bg-gold', olive: 'bg-olive', danger: 'bg-danger', warn: 'bg-warn', info: 'bg-info' }[tone];
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <span aria-hidden className={cx('size-2 rounded-full', dot)} />
      {label}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-raised px-1.5 py-0.5 text-[11px] font-medium text-muted">{children}</kbd>;
}

export function KeyValue({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-sm text-muted">{k}</dt>
          <dd className="mt-0.5 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Image with an initial as fallback (deleted avatars, blocked CDN, sandbox users). */
export function Avatar({ src, name, className = 'size-8 rounded-full' }: { src: string | null | undefined; name: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed)
    return (
      <span aria-hidden className={cx('inline-flex shrink-0 items-center justify-center bg-raised font-display font-semibold text-muted', className)}>
        {(name.trim()[0] ?? '?').toUpperCase()}
      </span>
    );
  return <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className={cx('shrink-0 object-cover', className)} />;
}
