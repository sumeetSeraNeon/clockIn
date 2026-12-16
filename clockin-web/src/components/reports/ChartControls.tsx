'use client';

import type { ChartOrder } from '@/lib/chart-selection';
import { cn } from '@/lib/cn';

export type ChartSortOption = {
  value: string;
  label: string;
};

export type ChartControlsValue = {
  order: ChartOrder;
  sort: string;
  limit: number;
};

type ChartControlsProps = {
  value: ChartControlsValue;
  onChange: (next: ChartControlsValue) => void;
  sortOptions: ChartSortOption[];
  className?: string;
  /** Hide Top/Bottom when chart only makes sense as top. */
  showOrder?: boolean;
  /** Hide limit select. */
  showLimit?: boolean;
};

const LIMIT_OPTIONS = [5, 7, 10] as const;

/** Compact per-chart Top/Bottom + Sort + Count controls. */
export function ChartControls({
  value,
  onChange,
  sortOptions,
  className,
  showOrder = true,
  showLimit = true,
}: ChartControlsProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-end gap-1.5 text-xs',
        className,
      )}
    >
      {showOrder ? (
        <div className="inline-flex rounded-md border border-border/80 bg-paper p-0.5">
          {(['top', 'bottom'] as const).map((order) => (
            <button
              key={order}
              type="button"
              onClick={() => onChange({ ...value, order })}
              className={cn(
                'rounded px-2 py-1 capitalize transition-colors',
                value.order === order
                  ? 'bg-card font-medium text-navy shadow-sm'
                  : 'text-slate hover:text-navy',
              )}
            >
              {order}
            </button>
          ))}
        </div>
      ) : null}

      {sortOptions.length > 1 ? (
        <label className="inline-flex items-center gap-1 text-slate">
          <span className="sr-only">Sort</span>
          <select
            value={value.sort}
            onChange={(e) => onChange({ ...value, sort: e.target.value })}
            className="rounded-md border border-border/80 bg-card px-2 py-1 text-xs text-navy"
          >
            {sortOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {showLimit ? (
        <label className="inline-flex items-center gap-1 text-slate">
          <span className="sr-only">Count</span>
          <select
            value={value.limit}
            onChange={(e) =>
              onChange({ ...value, limit: Number(e.target.value) })
            }
            className="rounded-md border border-border/80 bg-card px-2 py-1 text-xs text-navy"
          >
            {LIMIT_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}

type ChartFootnoteProps = {
  order: ChartOrder;
  shown: number;
  total: number;
  tableId?: string;
  className?: string;
};

/** “Showing top 7 of 42 · View all in table” under capped charts. */
export function ChartFootnote({
  order,
  shown,
  total,
  tableId,
  className,
}: ChartFootnoteProps) {
  if (total <= shown) {
    return (
      <p className={cn('mt-1 text-xs text-slate', className)}>
        Showing all {total}
      </p>
    );
  }

  return (
    <p className={cn('mt-1 text-xs text-slate', className)}>
      Showing {order} {shown} of {total}
      {tableId ? (
        <>
          {' · '}
          <button
            type="button"
            className="font-medium text-coral hover:underline"
            onClick={() => {
              document
                .getElementById(tableId)
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
          >
            View all in table
          </button>
        </>
      ) : null}
    </p>
  );
}

/** Default chart control state (top 7). */
export function defaultChartControls(
  sort: string,
  limit = 7,
): ChartControlsValue {
  return { order: 'top', sort, limit };
}
