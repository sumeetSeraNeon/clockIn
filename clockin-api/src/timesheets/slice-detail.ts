import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export type SliceForMinutes = {
  projectId: string | null;
  timesheetPeriod: {
    userId: string;
    periodStart: Date | null;
    periodEnd: Date | null;
  };
};

export type SliceDetailLine = {
  id: string;
  date: string;
  taskName: string | null;
  ticketRef: string | null;
  description: string | null;
  minutes: number;
  status: string;
};

export type SliceDetailHistory = {
  decision: string;
  approverName: string | null;
  reason: string | null;
  decidedAt: string | null;
};

export type SliceDetail = {
  sliceId: string;
  periodId: string;
  status: string;
  clientName: string | null;
  projectName: string;
  projectId: string | null;
  requesterName: string;
  requesterEmail: string;
  periodStart: string | null;
  periodEnd: string | null;
  lines: SliceDetailLine[];
  history: SliceDetailHistory[];
};

type PrismaLike = {
  timeLine: {
    findMany: (args: Prisma.TimeLineFindManyArgs) => Promise<any[]>;
  };
  timesheetPeriodSlice: {
    findFirst: (args: Prisma.TimesheetPeriodSliceFindFirstArgs) => Promise<any>;
  };
  approval: {
    findMany: (args: Prisma.ApprovalFindManyArgs) => Promise<any[]>;
  };
};

/**
 * Batch-sum non-draft line minutes for slices keyed by
 * userId|projectId|periodStart|periodEnd.
 */
export async function sumSliceMinutes(
  prisma: PrismaLike,
  organisationId: string,
  slices: SliceForMinutes[],
): Promise<Map<string, number>> {
  const durationByKey = new Map<string, number>();
  const datedSlices = slices.filter(
    (s) => s.timesheetPeriod.periodStart && s.timesheetPeriod.periodEnd,
  );
  if (datedSlices.length === 0) return durationByKey;

  const userIds = [
    ...new Set(datedSlices.map((s) => s.timesheetPeriod.userId)),
  ];
  const minDate = datedSlices.reduce(
    (min, s) =>
      s.timesheetPeriod.periodStart! < min
        ? s.timesheetPeriod.periodStart!
        : min,
    datedSlices[0]!.timesheetPeriod.periodStart!,
  );
  const maxDate = datedSlices.reduce(
    (max, s) =>
      s.timesheetPeriod.periodEnd! > max
        ? s.timesheetPeriod.periodEnd!
        : max,
    datedSlices[0]!.timesheetPeriod.periodEnd!,
  );

  const lines = await prisma.timeLine.findMany({
    where: {
      organisationId,
      status: { in: ['submitted', 'approved', 'rejected'] },
      timeEntry: {
        userId: { in: userIds },
        entryDate: { gte: minDate, lte: maxDate },
      },
    },
    select: {
      projectId: true,
      durationMinutes: true,
      timeEntry: {
        select: { userId: true, entryDate: true },
      },
    },
  });

  for (const slice of datedSlices) {
    const period = slice.timesheetPeriod;
    const key = `${period.userId}|${slice.projectId ?? 'null'}|${period.periodStart!.toISOString()}|${period.periodEnd!.toISOString()}`;
    if (durationByKey.has(key)) continue;
    let minutes = 0;
    for (const line of lines) {
      if (line.timeEntry.userId !== period.userId) continue;
      if ((line.projectId ?? null) !== (slice.projectId ?? null)) continue;
      const d = line.timeEntry.entryDate;
      if (d < period.periodStart! || d > period.periodEnd!) continue;
      minutes += line.durationMinutes ?? 0;
    }
    durationByKey.set(key, minutes);
  }

  return durationByKey;
}

export function sliceMinutesKey(
  userId: string,
  projectId: string | null,
  periodStart: Date,
  periodEnd: Date,
): string {
  return `${userId}|${projectId ?? 'null'}|${periodStart.toISOString()}|${periodEnd.toISOString()}`;
}

/**
 * Full slice detail for expand panels: non-draft lines + decision history.
 */
export async function loadSliceDetail(
  prisma: PrismaLike,
  organisationId: string,
  sliceId: string,
): Promise<SliceDetail> {
  const slice = await prisma.timesheetPeriodSlice.findFirst({
    where: { id: sliceId, organisationId },
    include: {
      project: {
        select: {
          id: true,
          name: true,
          client: { select: { id: true, name: true } },
        },
      },
      timesheetPeriod: {
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      },
    },
  });

  if (!slice) {
    throw new NotFoundException('Approval item not found');
  }

  const period = slice.timesheetPeriod;
  const periodStart = period.periodStart;
  const periodEnd = period.periodEnd;

  let lines: SliceDetailLine[] = [];
  if (periodStart && periodEnd) {
    const rawLines = await prisma.timeLine.findMany({
      where: {
        organisationId,
        status: { in: ['submitted', 'approved', 'rejected'] },
        projectId: slice.projectId ?? null,
        timeEntry: {
          userId: period.userId,
          entryDate: { gte: periodStart, lte: periodEnd },
        },
      },
      orderBy: [
        { timeEntry: { entryDate: 'asc' } },
        { createdAt: 'asc' },
      ],
      select: {
        id: true,
        description: true,
        durationMinutes: true,
        status: true,
        task: { select: { name: true } },
        ticket: { select: { reference: true } },
        timeEntry: { select: { entryDate: true } },
      },
    });

    lines = rawLines.map((line) => ({
      id: line.id,
      date: line.timeEntry.entryDate.toISOString().slice(0, 10),
      taskName: line.task?.name ?? null,
      ticketRef: line.ticket?.reference ?? null,
      description: line.description ?? null,
      minutes: line.durationMinutes ?? 0,
      status: line.status,
    }));
  }

  const historyRaw = await prisma.approval.findMany({
    where: {
      organisationId,
      timesheetPeriodSliceId: sliceId,
    },
    orderBy: { decidedAt: 'desc' },
    select: {
      decision: true,
      reason: true,
      decidedAt: true,
      approver: {
        select: {
          user: { select: { name: true, email: true } },
        },
      },
    },
  });

  const history: SliceDetailHistory[] = historyRaw.map((h) => ({
    decision: h.decision,
    approverName: h.approver
      ? h.approver.user.name || h.approver.user.email || null
      : null,
    reason: h.reason ?? null,
    decidedAt: h.decidedAt ? h.decidedAt.toISOString() : null,
  }));

  return {
    sliceId: slice.id,
    periodId: period.id,
    status: slice.status,
    clientName: slice.project?.client?.name ?? null,
    projectName: slice.project?.name ?? 'No project',
    projectId: slice.projectId,
    requesterName: period.user.name || period.user.email,
    requesterEmail: period.user.email,
    periodStart: periodStart
      ? periodStart.toISOString().slice(0, 10)
      : null,
    periodEnd: periodEnd ? periodEnd.toISOString().slice(0, 10) : null,
    lines,
    history,
  };
}
