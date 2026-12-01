import { Table2, LineChart as LineIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import { fmtNumber } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { IconButton } from './ui';

export interface Series {
  key: string;
  label: string;
  points: { bucket: string; value: number }[];
}

const COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)'];

function merge(series: Series[]): Record<string, string | number>[] {
  const buckets = [...new Set(series.flatMap((s) => s.points.map((p) => p.bucket)))].sort();
  return buckets.map((bucket) => ({ bucket, ...Object.fromEntries(series.map((s) => [s.key, s.points.find((p) => p.bucket === bucket)?.value ?? 0])) }));
}

function ChartTooltip({ active, payload, label, series, locale }: TooltipContentProps<number, string> & { series: Series[]; locale: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm shadow-panel">
      <p className="mb-1 font-medium">{new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(String(label)))}</p>
      {payload.map((p, i) => (
        <p key={String(p.dataKey)} className="flex items-center justify-between gap-6">
          <span className="flex items-center gap-1.5 text-muted">
            <span aria-hidden className="size-2.5 rounded-sm" style={{ background: COLORS[series.findIndex((s) => s.key === p.dataKey)] ?? COLORS[i] }} />
            {series.find((s) => s.key === p.dataKey)?.label}
          </span>
          <span className="num font-medium">{fmtNumber(Number(p.value), locale)}</span>
        </p>
      ))}
    </div>
  );
}

/**
 * Time series for one to three series (never two y-axes). A legend appears for two or more
 * series; every chart can switch to a table view for screen readers and exact values.
 */
export function TimeSeries({ title, description, series, kind = 'line', height = 220 }: { title: string; description?: string; series: Series[]; kind?: 'line' | 'bar'; height?: number }) {
  const { t, locale } = useI18n();
  const [table, setTable] = useState(false);
  const data = useMemo(() => merge(series), [series]);
  const empty = data.length === 0 || data.every((row) => series.every((s) => !row[s.key]));
  const tick = (v: string) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(new Date(v));
  return (
    <figure className="min-w-0">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <figcaption className="font-display text-base font-semibold">{title}</figcaption>
          {description && <p className="text-sm text-muted">{description}</p>}
        </div>
        <IconButton label={table ? t('Show chart') : t('Show table')} icon={table ? LineIcon : Table2} onClick={() => setTable((v) => !v)} />
      </div>
      {series.length > 1 && !table && (
        <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
          {series.map((s, i) => (
            <li key={s.key} className="flex items-center gap-1.5">
              <span aria-hidden className="h-0.5 w-4 rounded" style={{ background: COLORS[i] }} />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      {empty ? (
        <p className="flex items-center justify-center rounded-[var(--radius-control)] bg-raised text-sm text-muted" style={{ height }}>
          {t('No data for this period yet.')}
        </p>
      ) : table ? (
        <div className="max-h-[320px] overflow-auto rounded-[var(--radius-control)] border border-line">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-raised">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {t('Date')}
                </th>
                {series.map((s) => (
                  <th key={s.key} scope="col" className="px-3 py-2 text-right font-medium">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={String(row.bucket)} className="border-t border-line">
                  <td className="px-3 py-1.5">{tick(String(row.bucket))}</td>
                  {series.map((s) => (
                    <td key={s.key} className="num px-3 py-1.5 text-right">
                      {fmtNumber(Number(row[s.key]), locale)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ height }} role="img" aria-label={`${title}. ${t('Use “Show table” for exact values.')}`}>
          <ResponsiveContainer width="100%" height="100%">
            {kind === 'bar' ? (
              <BarChart data={data} barGap={2} barCategoryGap="20%" margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="bucket" tickFormatter={tick} tick={{ fill: 'var(--faint)', fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={24} />
                <YAxis allowDecimals={false} tick={{ fill: 'var(--faint)', fontSize: 12 }} axisLine={false} tickLine={false} width={40} />
                <Tooltip cursor={{ fill: 'var(--raised)' }} content={(p) => <ChartTooltip {...(p as TooltipContentProps<number, string>)} series={series} locale={locale} />} />
                {series.map((s, i) => (
                  <Bar key={s.key} dataKey={s.key} fill={COLORS[i]} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
                ))}
              </BarChart>
            ) : (
              <LineChart data={data} margin={{ top: 8, right: series.length > 1 ? 56 : 12, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="bucket" tickFormatter={tick} tick={{ fill: 'var(--faint)', fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={24} />
                <YAxis allowDecimals={false} tick={{ fill: 'var(--faint)', fontSize: 12 }} axisLine={false} tickLine={false} width={40} />
                <Tooltip cursor={{ stroke: 'var(--line-strong)', strokeWidth: 1 }} content={(p) => <ChartTooltip {...(p as TooltipContentProps<number, string>)} series={series} locale={locale} />} />
                {series.map((s, i) => (
                  <Line
                    key={s.key}
                    type="linear"
                    dataKey={s.key}
                    stroke={COLORS[i]}
                    strokeWidth={2}
                    dot={false}
                    activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--surface)' }}
                    isAnimationActive={false}
                    label={
                      series.length > 1
                        ? (props: { index?: number; x?: number | string; y?: number | string }) =>
                            props.index === data.length - 1 ? (
                              <text x={Number(props.x) + 6} y={Number(props.y)} dy={4} fontSize={12} fill="var(--muted)">
                                {s.label}
                              </text>
                            ) : (
                              <g />
                            )
                        : undefined
                    }
                  />
                ))}
              </LineChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </figure>
  );
}

/** Ranked magnitudes (top channels, commands…): horizontal bars with values as text. */
export function BarList({ items, empty }: { items: { label: string; value: number }[]; empty: string }) {
  const { locale } = useI18n();
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ol className="space-y-2">
      {items.map((item) => (
        <li key={item.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
          <span className="truncate text-sm">{item.label}</span>
          <span className="num text-sm font-medium">{fmtNumber(item.value, locale)}</span>
          <span className="col-span-2 h-2 overflow-hidden rounded-full bg-raised" aria-hidden>
            <span className="block h-full rounded-full" style={{ width: `${(item.value / max) * 100}%`, background: 'var(--series-1)' }} />
          </span>
        </li>
      ))}
    </ol>
  );
}
