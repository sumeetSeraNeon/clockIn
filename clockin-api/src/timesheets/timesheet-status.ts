/**
 * Pure status rules shared by submit, approvals, time edits and the
 * reconcile-slices script. Draft lines never count toward approval state.
 */

export type LineStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export type SliceStatus = 'submitted' | 'approved' | 'rejected';
export type PeriodRollupStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export type EntryStatus = 'draft' | 'submitted' | 'approved' | 'rejected';

/** Line statuses that belong to an approval slice (everything except draft). */
export const SLICE_LINE_STATUSES = ['submitted', 'approved', 'rejected'] as const;

/**
 * Slice status from its project's lines in the period.
 * Returns null when no submitted/approved/rejected lines remain (empty slice).
 */
export function deriveSliceStatus(
  lineStatuses: readonly string[],
): SliceStatus | null {
  const relevant = lineStatuses.filter((s) => s !== 'draft');
  if (relevant.length === 0) return null;
  if (relevant.some((s) => s === 'submitted')) return 'submitted';
  if (relevant.every((s) => s === 'approved')) return 'approved';
  return 'rejected';
}

/** Period status from its live (non-empty) slices. No live slices → draft. */
export function derivePeriodStatus(
  liveSliceStatuses: readonly string[],
): PeriodRollupStatus {
  if (liveSliceStatuses.length === 0) return 'draft';
  if (liveSliceStatuses.every((s) => s === 'approved')) return 'approved';
  const anySubmitted = liveSliceStatuses.some((s) => s === 'submitted');
  const anyRejected = liveSliceStatuses.some((s) => s === 'rejected');
  if (anyRejected && !anySubmitted) return 'rejected';
  return 'submitted';
}

/** Entry status from its lines. Null when the entry has no lines (leave as-is). */
export function deriveEntryStatus(
  lineStatuses: readonly string[],
): EntryStatus | null {
  if (lineStatuses.length === 0) return null;
  if (lineStatuses.every((s) => s === 'approved')) return 'approved';
  if (lineStatuses.some((s) => s === 'submitted')) return 'submitted';
  if (lineStatuses.some((s) => s === 'rejected')) return 'rejected';
  return 'draft';
}

/** Members may only change draft or rejected time. */
export function isLineEditable(status: string): boolean {
  return status === 'draft' || status === 'rejected';
}
