/** Local calendar date as YYYY-MM-DD for report query params. */
export function toDateParam(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Monday 00:00 → Sunday of the week containing `ref`. */
export function weekRange(ref = new Date()): { from: Date; to: Date } {
  const day = ref.getDay(); // 0 Sun … 6 Sat
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const from = new Date(ref);
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() + mondayOffset);
  const to = new Date(from);
  to.setDate(from.getDate() + 6);
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

/** First → last day of the calendar month containing `ref`. */
export function monthRange(ref = new Date()): { from: Date; to: Date } {
  const from = new Date(ref.getFullYear(), ref.getMonth(), 1);
  from.setHours(0, 0, 0, 0);
  const to = new Date(ref.getFullYear(), ref.getMonth() + 1, 0);
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

/** Monday → Sunday of the week before the week containing `ref`. */
export function lastWeekRange(ref = new Date()): { from: Date; to: Date } {
  const { from: thisMonday } = weekRange(ref);
  const from = new Date(thisMonday);
  from.setDate(thisMonday.getDate() - 7);
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(from.getDate() + 6);
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

/** Alias for current calendar month. */
export function thisMonthRange(ref = new Date()): { from: Date; to: Date } {
  return monthRange(ref);
}

/** Previous calendar month. */
export function lastMonthRange(ref = new Date()): { from: Date; to: Date } {
  const from = new Date(ref.getFullYear(), ref.getMonth() - 1, 1);
  from.setHours(0, 0, 0, 0);
  const to = new Date(ref.getFullYear(), ref.getMonth(), 0);
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

function quarterStartMonth(monthIndex: number): number {
  return Math.floor(monthIndex / 3) * 3;
}

/** Calendar quarter containing `ref` (Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec). */
export function thisQuarterRange(ref = new Date()): { from: Date; to: Date } {
  const startMonth = quarterStartMonth(ref.getMonth());
  const from = new Date(ref.getFullYear(), startMonth, 1);
  from.setHours(0, 0, 0, 0);
  const to = new Date(ref.getFullYear(), startMonth + 3, 0);
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

/** Previous calendar quarter. */
export function lastQuarterRange(ref = new Date()): { from: Date; to: Date } {
  const startMonth = quarterStartMonth(ref.getMonth()) - 3;
  const from = new Date(ref.getFullYear(), startMonth, 1);
  from.setHours(0, 0, 0, 0);
  const to = new Date(ref.getFullYear(), startMonth + 3, 0);
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

export type DatePreset =
  | 'this_week'
  | 'last_week'
  | 'this_month'
  | 'last_month'
  | 'this_quarter'
  | 'last_quarter'
  | 'custom';

export function rangeForPreset(
  preset: Exclude<DatePreset, 'custom'>,
  ref = new Date(),
): { from: Date; to: Date } {
  switch (preset) {
    case 'this_week':
      return weekRange(ref);
    case 'last_week':
      return lastWeekRange(ref);
    case 'this_month':
      return thisMonthRange(ref);
    case 'last_month':
      return lastMonthRange(ref);
    case 'this_quarter':
      return thisQuarterRange(ref);
    case 'last_quarter':
      return lastQuarterRange(ref);
  }
}

/** Parse YYYY-MM-DD as a local calendar date (noon to avoid DST edges). */
export function parseDateParam(value: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

/** Seven local dates Mon→Sun for the week containing `ref`. */
export function weekDayParams(ref = new Date()): string[] {
  const { from } = weekRange(ref);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(from);
    d.setDate(from.getDate() + i);
    return toDateParam(d);
  });
}

/** Monday = 0 … Sunday = 6 for a YYYY-MM-DD local date. */
function mondayBasedWeekday(day: string): number {
  const weekday = parseDateParam(day.slice(0, 10)).getDay(); // 0 Sun … 6 Sat
  return weekday === 0 ? 6 : weekday - 1;
}

/**
 * Pad a sorted list of YYYY-MM-DD days into Mon→Sun week rows.
 * Cells outside the list are null so a calendar grid stays aligned.
 */
export function calendarWeeksMonSun(days: string[]): (string | null)[][] {
  const unique = [...new Set(days.map((d) => d.slice(0, 10)))].sort();
  if (unique.length === 0) return [];

  const first = unique[0];
  const last = unique[unique.length - 1];
  const selectable = new Set(unique);

  const start = parseDateParam(first);
  start.setDate(start.getDate() - mondayBasedWeekday(first));

  const end = parseDateParam(last);
  const trailing = 6 - mondayBasedWeekday(last);
  end.setDate(end.getDate() + trailing);

  const weeks: (string | null)[][] = [];
  let row: (string | null)[] = [];
  const cursor = new Date(start);
  while (cursor <= end) {
    const key = toDateParam(cursor);
    row.push(selectable.has(key) ? key : null);
    if (row.length === 7) {
      weeks.push(row);
      row = [];
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return weeks;
}

/** Inclusive YYYY-MM-DD list from `from` through `to` (local). */
export function dateParamsInRange(from: string, to: string): string[] {
  const start = parseDateParam(from.slice(0, 10));
  const end = parseDateParam(to.slice(0, 10));
  if (end < start) return [];
  const out: string[] = [];
  const cursor = new Date(start);
  while (cursor <= end) {
    out.push(toDateParam(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
}

/** `YYYY-MM` from a YYYY-MM-DD (or longer ISO) string. */
export function yearMonthFromDateParam(day: string): string {
  return day.slice(0, 7);
}

/** Distinct calendar months (`YYYY-MM`) spanned by an inclusive date range. */
export function yearMonthsInRange(from: string, to: string): string[] {
  const days = dateParamsInRange(from, to);
  const months: string[] = [];
  for (const d of days) {
    const ym = yearMonthFromDateParam(d);
    if (months[months.length - 1] !== ym) months.push(ym);
  }
  return months;
}

/** Keep only days whose month matches `yearMonth` (`YYYY-MM`). */
export function dateParamsInYearMonth(
  days: string[],
  yearMonth: string,
): string[] {
  const ym = yearMonth.slice(0, 7);
  return days.filter((d) => yearMonthFromDateParam(d) === ym);
}

/** Previous/next month within `months`, or null at the edge. */
export function adjacentYearMonth(
  months: string[],
  current: string,
  delta: -1 | 1,
): string | null {
  const ym = current.slice(0, 7);
  const i = months.indexOf(ym);
  if (i < 0) return months[0] ?? null;
  return months[i + delta] ?? null;
}

/** Normalise API date (ISO or YYYY-MM-DD) to YYYY-MM-DD. */
export function toDateKey(value: string): string {
  return value.slice(0, 10);
}

export function formatWeekLabel(from: Date, to: Date): string {
  return formatDisplayDateRange(toDateParam(from), toDateParam(to));
}

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** User-facing label: `25 Nov 2026` from YYYY-MM-DD or Date. */
export function formatDisplayDate(value: string | Date): string {
  const key =
    typeof value === 'string' ? value.slice(0, 10) : toDateParam(value);
  const d = parseDateParam(key);
  const y = d.getFullYear();
  const mon = MONTH_SHORT[d.getMonth()] ?? 'Jan';
  const day = String(d.getDate()).padStart(2, '0');
  return `${day} ${mon} ${y}`;
}

/** Single day or `25 Nov 2026 – 19 Nov 2026`. */
export function formatDisplayDateRange(
  from: string | Date,
  to?: string | Date | null,
): string {
  const a = formatDisplayDate(from);
  if (to == null) return a;
  const fromKey =
    typeof from === 'string' ? from.slice(0, 10) : toDateParam(from);
  const toKey = typeof to === 'string' ? to.slice(0, 10) : toDateParam(to);
  if (fromKey === toKey) return a;
  return `${a} – ${formatDisplayDate(to)}`;
}

/** Weekday short label for a YYYY-MM-DD (local), e.g. Mon. */
export function weekdayShort(value: string): string {
  return parseDateParam(value.slice(0, 10)).toLocaleDateString(undefined, {
    weekday: 'short',
  });
}

/** User-facing month label from `YYYY-MM` → `Nov-2026`. */
export function formatDisplayYearMonth(yearMonth: string): string {
  const [y, m] = yearMonth.slice(0, 7).split('-');
  const mon = MONTH_SHORT[Number(m) - 1] ?? m;
  return `${mon}-${y}`;
}
