import type { Prisma } from '@prisma/client';
import {
  derivePeriodStatus,
  deriveSliceStatus,
  SLICE_LINE_STATUSES,
} from './timesheet-status';

export type ReconcileReport = {
  periodId: string;
  deletedSliceIds: string[];
  updatedSlices: Array<{ id: string; from: string; to: string }>;
  period: { from: string; to: string } | null;
};

export function reconcileChanged(report: ReconcileReport): boolean {
  return (
    report.deletedSliceIds.length > 0 ||
    report.updatedSlices.length > 0 ||
    report.period !== null
  );
}

/**
 * Make one period's slices match its time lines:
 * - slice status from submitted/approved/rejected lines (drafts ignored)
 * - empty slice without decision history → deleted
 * - empty slice with history → kept at last decision, not counted for period
 * - period status from live slices; none live → draft
 * Periods that never had slices (pre-slice data) and locked periods are left alone.
 *
 * Shared by TimesheetsService and prisma/reconcile-slices.ts.
 */
export async function reconcilePeriod(
  tx: Prisma.TransactionClient,
  organisationId: string,
  periodId: string,
): Promise<ReconcileReport> {
  const report: ReconcileReport = {
    periodId,
    deletedSliceIds: [],
    updatedSlices: [],
    period: null,
  };

  const period = await tx.timesheetPeriod.findFirst({
    where: { id: periodId, organisationId },
  });
  if (!period || period.status === 'locked') return report;
  if (!period.periodStart || !period.periodEnd) return report;

  const slices = await tx.timesheetPeriodSlice.findMany({
    where: { timesheetPeriodId: period.id, organisationId },
  });
  if (slices.length === 0) return report;

  const lines = await tx.timeLine.findMany({
    where: {
      organisationId,
      status: { in: [...SLICE_LINE_STATUSES] },
      timeEntry: {
        userId: period.userId,
        entryDate: { gte: period.periodStart, lte: period.periodEnd },
      },
    },
    select: { projectId: true, status: true },
  });

  const liveStatuses: string[] = [];
  for (const slice of slices) {
    const statuses = lines
      .filter((l) => (l.projectId ?? null) === (slice.projectId ?? null))
      .map((l) => l.status);
    const next = deriveSliceStatus(statuses);

    if (next === null) {
      const lastDecision = await tx.approval.findFirst({
        where: {
          organisationId,
          timesheetPeriodSliceId: slice.id,
          decision: { in: ['approved', 'rejected'] },
        },
        orderBy: { createdAt: 'desc' },
        select: { decision: true },
      });
      if (!lastDecision) {
        await tx.timesheetPeriodSlice.delete({ where: { id: slice.id } });
        report.deletedSliceIds.push(slice.id);
        continue;
      }
      const decided = lastDecision.decision as 'approved' | 'rejected';
      if (slice.status !== decided) {
        await tx.timesheetPeriodSlice.update({
          where: { id: slice.id },
          data: { status: decided, decidedAt: slice.decidedAt ?? new Date() },
        });
        report.updatedSlices.push({
          id: slice.id,
          from: slice.status,
          to: decided,
        });
      }
      continue;
    }

    liveStatuses.push(next);
    if (next !== slice.status) {
      await tx.timesheetPeriodSlice.update({
        where: { id: slice.id },
        data: {
          status: next,
          decidedAt:
            next === 'submitted'
              ? null
              : slice.status === 'submitted'
                ? new Date()
                : slice.decidedAt,
        },
      });
      report.updatedSlices.push({ id: slice.id, from: slice.status, to: next });
    }
  }

  const periodNext = derivePeriodStatus(liveStatuses);
  if (periodNext === 'draft') {
    if (period.status !== 'draft' || period.submittedAt) {
      await tx.timesheetPeriod.update({
        where: { id: period.id },
        data: { status: 'draft', submittedAt: null },
      });
      report.period = { from: period.status, to: 'draft' };
    }
  } else if (periodNext !== period.status) {
    await tx.timesheetPeriod.update({
      where: { id: period.id },
      data: { status: periodNext },
    });
    report.period = { from: period.status, to: periodNext };
  }

  return report;
}
