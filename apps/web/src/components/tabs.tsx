import { Tabs as RT } from 'radix-ui';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { cx } from '../lib/format';

/** Tabs whose selection lives in the URL (?tab=), so reloads and shared links keep the view. */
export function Tabs({ tabs, children, param = 'tab' }: { tabs: { value: string; label: string; hidden?: boolean }[]; children: (value: string) => ReactNode; param?: string }) {
  const [params, setParams] = useSearchParams();
  const visible = tabs.filter((t) => !t.hidden);
  const value = visible.find((t) => t.value === params.get(param))?.value ?? visible[0]?.value ?? '';
  return (
    <RT.Root
      value={value}
      onValueChange={(v) =>
        setParams(
          (p) => {
            const next = new URLSearchParams(p);
            next.set(param, v);
            return next;
          },
          { replace: true },
        )
      }
    >
      <RT.List className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
        {visible.map((t) => (
          <RT.Trigger
            key={t.value}
            value={t.value}
            className={cx('-mb-px border-b-2 px-3 py-2 font-medium whitespace-nowrap', t.value === value ? 'border-gold text-text' : 'border-transparent text-muted hover:text-text')}
          >
            {t.label}
          </RT.Trigger>
        ))}
      </RT.List>
      <RT.Content value={value} className="focus-visible:outline-none">
        {children(value)}
      </RT.Content>
    </RT.Root>
  );
}
