export type UtilRange =
  | 'under50'
  | '50to80'
  | '80to100'
  | 'over100'
  | 'noCapacity';

export const UTIL_RANGE_ORDER: UtilRange[] = [
  'under50',
  '50to80',
  '80to100',
  'over100',
  'noCapacity',
];

export function utilRange(pct: number | null | undefined): UtilRange {
  if (pct == null || !Number.isFinite(pct)) return 'noCapacity';
  if (pct < 50) return 'under50';
  if (pct < 80) return '50to80';
  if (pct <= 100) return '80to100';
  return 'over100';
}

/** Count people into utilisation spread buckets. */
export function countUtilRanges(
  people: Array<{ utilisationPct: number | null }>,
): Record<UtilRange, number> {
  const counts: Record<UtilRange, number> = {
    under50: 0,
    '50to80': 0,
    '80to100': 0,
    over100: 0,
    noCapacity: 0,
  };
  for (const p of people) {
    counts[utilRange(p.utilisationPct)] += 1;
  }
  return counts;
}
