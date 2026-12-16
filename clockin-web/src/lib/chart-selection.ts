export type ChartOrder = 'top' | 'bottom';

export type SelectChartRowsOptions<T> = {
  order: ChartOrder;
  /** Return null/undefined to exclude the row from the chart. */
  metric: (row: T) => number | null | undefined;
  limit: number;
};

export type SelectChartRowsResult<T> = {
  rows: T[];
  total: number;
};

/**
 * Pick top/bottom N rows by a metric for chart display.
 * Ties keep a stable original order. Null metrics are excluded.
 */
export function selectChartRows<T>(
  rows: T[],
  options: SelectChartRowsOptions<T>,
): SelectChartRowsResult<T> {
  const { order, metric, limit } = options;
  const indexed = rows
    .map((row, index) => {
      const value = metric(row);
      if (value == null || !Number.isFinite(value)) return null;
      return { row, value, index };
    })
    .filter((x): x is { row: T; value: number; index: number } => x != null);

  indexed.sort((a, b) => {
    if (a.value !== b.value) {
      return order === 'top' ? b.value - a.value : a.value - b.value;
    }
    return a.index - b.index;
  });

  const capped = Math.max(0, limit);
  return {
    rows: indexed.slice(0, capped).map((x) => x.row),
    total: indexed.length,
  };
}
