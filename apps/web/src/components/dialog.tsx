import { X } from 'lucide-react';
import { AlertDialog as RA, Dialog as RD } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import { cx } from '../lib/format';
import { useT } from '../lib/i18n';
import { Button } from './ui';

export function Dialog({ open, onOpenChange, title, description, children, footer, wide }: { open: boolean; onOpenChange(v: boolean): void; title: string; description?: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const t = useT();
  return (
    <RD.Root open={open} onOpenChange={onOpenChange}>
      <RD.Portal>
        <RD.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <RD.Content className={cx('fixed top-1/2 left-1/2 z-50 flex max-h-[90dvh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-[var(--radius-panel)] border border-line bg-surface shadow-panel', wide ? 'max-w-3xl' : 'max-w-lg')}>
          <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
            <div>
              <RD.Title className="font-display text-lg font-semibold">{title}</RD.Title>
              {description ? <RD.Description className="mt-0.5 text-sm text-muted">{description}</RD.Description> : <RD.Description className="sr-only">{title}</RD.Description>}
            </div>
            <RD.Close className="rounded p-1 text-faint hover:text-text" aria-label={t('Close')}>
              <X className="size-5" />
            </RD.Close>
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}

export function Drawer({ open, onOpenChange, title, children }: { open: boolean; onOpenChange(v: boolean): void; title: string; children: ReactNode }) {
  const t = useT();
  return (
    <RD.Root open={open} onOpenChange={onOpenChange}>
      <RD.Portal>
        <RD.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <RD.Content className="fixed top-0 right-0 z-50 flex h-dvh w-[min(560px,100vw)] flex-col border-l border-line bg-surface shadow-panel">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <RD.Title className="font-display text-lg font-semibold">{title}</RD.Title>
            <RD.Description className="sr-only">{title}</RD.Description>
            <RD.Close className="rounded p-1 text-faint hover:text-text" aria-label={t('Close')}>
              <X className="size-5" />
            </RD.Close>
          </div>
          <div className="flex-1 overflow-y-auto p-5">{children}</div>
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}

/** Confirmation for irreversible or risky actions; optionally requires typing a word. */
export function ConfirmButton({
  children,
  title,
  body,
  confirmLabel,
  onConfirm,
  danger = true,
  typeToConfirm,
  buttonProps,
}: {
  children: ReactNode;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm(): Promise<unknown> | void;
  danger?: boolean;
  typeToConfirm?: string;
  buttonProps?: Parameters<typeof Button>[0];
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');
  return (
    <RA.Root open={open} onOpenChange={(v) => (setOpen(v), setTyped(''))}>
      <RA.Trigger asChild>
        <Button variant={danger ? 'danger' : 'secondary'} {...buttonProps}>
          {children}
        </Button>
      </RA.Trigger>
      <RA.Portal>
        <RA.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <RA.Content className="fixed top-1/2 left-1/2 z-50 w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius-panel)] border border-line bg-surface p-5 shadow-panel">
          <RA.Title className="font-display text-lg font-semibold">{title}</RA.Title>
          <RA.Description asChild>
            <div className="mt-2 text-sm text-muted">{body}</div>
          </RA.Description>
          {typeToConfirm && (
            <label className="mt-4 block text-sm">
              {t('Type {word} to confirm', { word: typeToConfirm })}
              <input value={typed} onChange={(e) => setTyped(e.target.value)} className="mt-1 h-10 w-full rounded-[var(--radius-control)] border border-line-strong bg-sunken px-3" autoComplete="off" />
            </label>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <RA.Cancel asChild>
              <Button variant="ghost">{t('Cancel')}</Button>
            </RA.Cancel>
            <Button
              variant={danger ? 'danger' : 'primary'}
              loading={busy}
              disabled={Boolean(typeToConfirm) && typed !== typeToConfirm}
              onClick={async () => {
                setBusy(true);
                try {
                  await onConfirm();
                  setOpen(false);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {confirmLabel}
            </Button>
          </div>
        </RA.Content>
      </RA.Portal>
    </RA.Root>
  );
}
