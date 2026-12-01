import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { cx } from '../lib/format';
import { useT } from '../lib/i18n';

export type ToastLevel = 'success' | 'error' | 'warning' | 'info';
interface Toast {
  id: number;
  level: ToastLevel;
  title: string;
  body?: string;
}

const Ctx = createContext<((t: Omit<Toast, 'id'>) => void) | null>(null);
let seq = 0;

const ICONS = { success: CircleCheck, error: CircleAlert, warning: TriangleAlert, info: Info };
const TONES = { success: 'text-olive-ink', error: 'text-danger', warning: 'text-warn', info: 'text-info' };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const t = useT();
  const push = useCallback((toast: Omit<Toast, 'id'>) => {
    const id = ++seq;
    setToasts((list) => [...list.slice(-3), { ...toast, id }]);
    setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), toast.level === 'error' ? 8000 : 4500);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div aria-live="polite" role="status" className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2">
        {toasts.map((toast) => {
          const Icon = ICONS[toast.level];
          return (
            <div key={toast.id} className="toast-in pointer-events-auto flex gap-3 rounded-[var(--radius-control)] border border-line bg-surface p-3 shadow-panel">
              <Icon aria-hidden className={cx('mt-0.5 size-5 shrink-0', TONES[toast.level])} />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{toast.title}</p>
                {toast.body && <p className="mt-0.5 text-sm break-words text-muted">{toast.body}</p>}
              </div>
              <button type="button" onClick={() => setToasts((l) => l.filter((x) => x.id !== toast.id))} className="self-start rounded p-1 text-faint hover:text-text" aria-label={t('Dismiss')}>
                <X className="size-4" />
              </button>
            </div>
          );
        })}
      </div>
    </Ctx.Provider>
  );
}

export function useToast() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('ToastProvider missing');
  return ctx;
}
