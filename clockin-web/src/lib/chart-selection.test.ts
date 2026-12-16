import { describe, expect, it } from 'vitest';
import { selectChartRows } from './chart-selection';

type Row = { id: string; value: number | null };

const rows: Row[] = [
  { id: 'a', value: 10 },
  { id: 'b', value: 40 },
  { id: 'c', value: 40 },
  { id: 'd', value: 5 },
  { id: 'e', value: null },
  { id: 'f', value: 20 },
];

describe('selectChartRows', () => {
  it('returns top N by metric', () => {
    const result = selectChartRows(rows, {
      order: 'top',
      metric: (r) => r.value,
      limit: 3,
    });
    expect(result.total).toBe(5);
    expect(result.rows.map((r) => r.id)).toEqual(['b', 'c', 'f']);
  });

  it('returns bottom N by metric', () => {
    const result = selectChartRows(rows, {
      order: 'bottom',
      metric: (r) => r.value,
      limit: 2,
    });
    expect(result.rows.map((r) => r.id)).toEqual(['d', 'a']);
  });

  it('keeps stable order on ties', () => {
    const result = selectChartRows(rows, {
      order: 'top',
      metric: (r) => r.value,
      limit: 2,
    });
    expect(result.rows.map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('excludes null metrics from total', () => {
    const result = selectChartRows(rows, {
      order: 'top',
      metric: (r) => r.value,
      limit: 10,
    });
    expect(result.total).toBe(5);
    expect(result.rows.every((r) => r.value != null)).toBe(true);
  });

  it('returns fewer than limit when not enough rows', () => {
    const result = selectChartRows(rows.slice(0, 2), {
      order: 'top',
      metric: (r) => r.value,
      limit: 7,
    });
    expect(result.rows).toHaveLength(2);
    expect(result.total).toBe(2);
  });

  it('handles zero/negative limit as empty selection', () => {
    const result = selectChartRows(rows, {
      order: 'top',
      metric: (r) => r.value,
      limit: 0,
    });
    expect(result.rows).toEqual([]);
    expect(result.total).toBe(5);
  });
});
