import { describe, expect, it } from 'vitest';
import {
  countUtilRanges,
  utilRange,
  UTIL_RANGE_ORDER,
} from './utilisation-ranges';
import { selectChartRows } from './chart-selection';

describe('utilRange', () => {
  it('maps boundaries', () => {
    expect(utilRange(null)).toBe('noCapacity');
    expect(utilRange(49.9)).toBe('under50');
    expect(utilRange(50)).toBe('50to80');
    expect(utilRange(79.9)).toBe('50to80');
    expect(utilRange(80)).toBe('80to100');
    expect(utilRange(100)).toBe('80to100');
    expect(utilRange(100.1)).toBe('over100');
  });
});

describe('countUtilRanges at scale', () => {
  it('sums to headcount for 150 people', () => {
    const people = Array.from({ length: 150 }, (_, i) => {
      if (i < 10) return { utilisationPct: null };
      if (i < 40) return { utilisationPct: 20 + (i % 20) };
      if (i < 90) return { utilisationPct: 50 + (i % 25) };
      if (i < 130) return { utilisationPct: 80 + (i % 20) };
      return { utilisationPct: 105 + (i % 10) };
    });
    const counts = countUtilRanges(people);
    const total = UTIL_RANGE_ORDER.reduce((s, k) => s + counts[k], 0);
    expect(total).toBe(150);
    expect(counts.noCapacity).toBe(10);
    expect(counts.under50).toBe(30);
    expect(counts['50to80']).toBe(50);
    expect(counts['80to100']).toBe(40);
    expect(counts.over100).toBe(20);
  });

  it('top and bottom 7 stay capped with 150 rows', () => {
    const people = Array.from({ length: 150 }, (_, i) => ({
      id: `u${i}`,
      utilisationPct: i,
    }));
    const top = selectChartRows(people, {
      order: 'top',
      limit: 7,
      metric: (p) => p.utilisationPct,
    });
    const bottom = selectChartRows(people, {
      order: 'bottom',
      limit: 7,
      metric: (p) => p.utilisationPct,
    });
    expect(top.total).toBe(150);
    expect(top.rows).toHaveLength(7);
    expect(top.rows[0]!.utilisationPct).toBe(149);
    expect(bottom.rows[0]!.utilisationPct).toBe(0);
  });
});
