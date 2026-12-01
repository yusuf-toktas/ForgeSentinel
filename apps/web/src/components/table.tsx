import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { cx } from '../lib/format';
import { useT } from '../lib/i18n';

export interface Column<T> {
  key: string;
  header: string;
  cell(row: T): ReactNode;
  className?: string;
  /** Hidden on narrow screens; the row still shows the most important columns. */
  hideOnMobile?: boolean;
}

export function DataTable<T>({ rows, columns, rowKey, onRowClick, empty, caption }: { rows: T[]; columns: Column<T>[]; rowKey(row: T): string | number; onRowClick?(row: T): void; empty?: ReactNode; caption?: string }) {
  if (!rows.length && empty) return <>{empty}</>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr className="border-b border-line text-sm text-muted">
            {columns.map((c) => (
              <th key={c.key} scope="col" className={cx('px-3 py-2.5 font-medium whitespace-nowrap', c.hideOnMobile && 'hidden md:table-cell', c.className)}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={cx('border-b border-line last:border-b-0', onRowClick && 'cursor-pointer hover:bg-raised focus-within:bg-raised')}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              onKeyDown={onRowClick ? (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onRowClick(row)) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} className={cx('px-3 py-2.5 align-top', c.hideOnMobile && 'hidden md:table-cell', c.className)}>
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage(p: number): void }) {
  const t = useT();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  return (
    <nav aria-label={t('Pagination')} className="flex items-center justify-between gap-3 pt-4 text-sm">
      <span className="text-muted">{t('Page {page} of {pages} ({total} items)', { page, pages, total })}</span>
      <div className="flex gap-1">
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-control)] border border-line px-2 hover:bg-raised disabled:opacity-40">
          <ChevronLeft aria-hidden className="size-4" />
          {t('Previous')}
        </button>
        <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className="inline-flex h-8 items-center gap-1 rounded-[var(--radius-control)] border border-line px-2 hover:bg-raised disabled:opacity-40">
          {t('Next')}
          <ChevronRight aria-hidden className="size-4" />
        </button>
      </div>
    </nav>
  );
}

/** Search box with debounce; filters live in the URL so views can be shared and reloaded. */
export function SearchInput({ value, onChange, placeholder }: { value: string; onChange(v: string): void; placeholder?: string }) {
  const t = useT();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    const id = setTimeout(() => text !== value && onChange(text), 300);
    return () => clearTimeout(id);
  }, [text, value, onChange]);
  return (
    <label className="relative block min-w-[220px] flex-1">
      <span className="sr-only">{placeholder ?? t('Search')}</span>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder ?? t('Search')} type="search" className="h-10 w-full rounded-[var(--radius-control)] border border-line-strong bg-sunken pr-3 pl-9 placeholder:text-faint focus:border-gold focus:outline-none" />
    </label>
  );
}
