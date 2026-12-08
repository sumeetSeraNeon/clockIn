import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TimesheetPeriod } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthMembership } from '../auth/auth.types';
import { scopeFor } from '../auth/permissions';
import { VisibilityService } from '../auth/visibility.service';
import { PrismaService } from '../prisma/prisma.service';
import { ApprovalsLogQueryDto } from './dto/approvals-log-query.dto';
import { ListPendingQueryDto } from './dto/list-pending-query.dto';
import { RejectTimesheetDto } from './dto/reject-timesheet.dto';
import { SubmitTimesheetDto } from './dto/submit-timesheet.dto';

const ENTITY_TYPE = 'timesheet_period';

/** Period statuses that lock member edits. */
export const LOCKED_PERIOD_STATUSES = ['submitted', 'approved', 'locked'] as const;

type PeriodWithApprovals = TimesheetPeriod & {
  approvals: {
    id: string;
    decision: string | null;
    reason: string | null;
    decidedAt: Date | null;
    approverId: string | null;
    createdAt: Date;
  }[];
  user: { id: string; email: string; name: string | null };
};

type SubmitSkipped = {
  reason: 'org_lock' | 'period_conflict' | 'period_locked';
  count: number;
  dates: string[];
};

type SubmitEligibleLine = {
  id: string;
  minutes: number;
  description: string | null;
  taskId: string | null;
  taskName: string;
  projectId: string | null;
  projectName: string;
  clientId: string | null;
  clientName: string | null;
};

type SubmitEligibleEntry = {
  id: string;
  entryDate: string;
  minutes: number;
  projectIds: Array<string | null>;
  running: boolean;
  lines: SubmitEligibleLine[];
};

type SubmitPreviewGroup = {
  clientId: string | null;
  clientName: string;
  entryCount: number;
  minutes: number;
  projects: Array<{
    projectId: string | null;
    projectName: string;
    entryCount: number;
    minutes: number;
    tasks: Array<{
      taskId: string | null;
      taskName: string;
      entryCount: number;
      minutes: number;
    }>;
  }>;
};

type SubmitPlan = {
  rangeStart: string;
  rangeEnd: string;
  lockYmd: string | null;
  runningCount: number;
  eligible: SubmitEligibleEntry[];
  skipped: SubmitSkipped[];
  groups: SubmitPreviewGroup[];
};

@Injectable()
export class TimesheetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly _visibility: VisibilityService,
  ) {}

  /** Get (or describe) the caller's period for a range (day or week). */
  async getMine(
    organisationId: string,
    userId: string,
    periodStart: string,
    periodEnd: string,
  ) {
    this.assertRange(periodStart, periodEnd);
    const start = this.dateOnly(periodStart);
    const end = this.dateOnly(periodEnd);

    const period = await this.prisma.timesheetPeriod.findFirst({
      where: {
        organisationId,
        userId,
        periodStart: start,
        periodEnd: end,
      },
      include: this.periodInclude(),
    });

    const entryStats = await this.entryStats(
      organisationId,
      userId,
      start,
      end,
    );

    const draftCount = await this.prisma.timeEntry.count({
      where: {
        organisationId,
        userId,
        entryDate: { gte: start, lte: end },
        status: { in: ['draft', 'rejected'] },
      },
    });

    const conflictDays = await this.lockedDaysInRange(
      organisationId,
      userId,
      start,
      end,
      period?.id,
    );

    // Hard seal only for admin-style `locked`. Approved days stay open for new drafts + re-submit.
    const hardLocked = period != null && period.status === 'locked';
    const canSubmitBase =
      !hardLocked && draftCount > 0 && entryStats.runningCount === 0;

    return {
      period: period ? this.toResponse(period) : null,
      periodStart,
      periodEnd,
      ...entryStats,
      conflictDays,
      canSubmit: canSubmitBase && conflictDays.length === 0,
      locked: hardLocked,
    };
  }

  async submitPreview(
    organisationId: string,
    userId: string,
    dto: SubmitTimesheetDto,
  ) {
    const plan = await this.planSubmit(organisationId, userId, dto);
    return this.toSubmitSummary(plan);
  }

  async submit(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    dto: SubmitTimesheetDto,
  ) {
    const plan = await this.planSubmit(organisationId, userId, dto);

    if (plan.runningCount > 0) {
      throw new BadRequestException(
        'Stop running timers before submitting this period',
      );
    }

    if (plan.eligible.length === 0) {
      throw new BadRequestException(
        this.emptySubmitMessage(dto, plan.skipped),
      );
    }

    const lineFilter = this.submitLineFilter(dto);
    const byDay = new Map<string, typeof plan.eligible>();
    for (const entry of plan.eligible) {
      const day = entry.entryDate.slice(0, 10);
      const list = byDay.get(day) ?? [];
      list.push(entry);
      byDay.set(day, list);
    }

    const periodIds: string[] = [];
    const submittedEntries: typeof plan.eligible = [];
    let submittedEntryCount = 0;
    let submittedMinutes = 0;

    for (const [day, dayEntries] of [...byDay.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const dayStart = this.dateOnly(day);
      const dayEnd = dayStart;

      let period = await this.prisma.timesheetPeriod.findFirst({
        where: {
          organisationId,
          userId,
          periodStart: dayStart,
          periodEnd: dayEnd,
        },
      });

      if (period?.status === 'locked') {
        plan.skipped.push({
          reason: 'period_locked',
          count: dayEntries.length,
          dates: [day],
        });
        continue;
      }

      const conflictDays = await this.lockedDaysInRange(
        organisationId,
        userId,
        dayStart,
        dayEnd,
        period?.id,
      );
      if (conflictDays.length > 0) {
        plan.skipped.push({
          reason: 'period_conflict',
          count: dayEntries.length,
          dates: [day],
        });
        continue;
      }

      const oldStatus = period?.status ?? null;
      if (!period) {
        period = await this.prisma.timesheetPeriod.create({
          data: {
            organisationId,
            userId,
            periodStart: dayStart,
            periodEnd: dayEnd,
            status: 'submitted',
            submittedAt: new Date(),
          },
        });
      } else {
        period = await this.prisma.timesheetPeriod.update({
          where: { id: period.id },
          data: {
            status: 'submitted',
            submittedAt: new Date(),
          },
        });
      }

      const entryIds = dayEntries.map((e) => e.id);
      const touchedProjects = new Set<string | null>();
      for (const entry of dayEntries) {
        submittedMinutes += entry.minutes;
        submittedEntries.push(entry);
        for (const projectId of entry.projectIds) {
          touchedProjects.add(projectId);
        }
      }

      await this.prisma.timeEntry.updateMany({
        where: { id: { in: entryIds }, organisationId },
        data: { status: 'submitted' },
      });

      await this.prisma.timeLine.updateMany({
        where: {
          organisationId,
          timeEntryId: { in: entryIds },
          status: { in: ['draft', 'rejected'] },
          ...lineFilter,
        },
        data: { status: 'submitted' },
      });

      await this.upsertSlicesForProjects(
        organisationId,
        period.id,
        [...touchedProjects],
      );

      await this.audit.writeAudit({
        organisationId,
        actorMembershipId: membership.id,
        entityType: ENTITY_TYPE,
        entityId: period.id,
        action: 'submit',
        oldValue: oldStatus ? { status: oldStatus } : null,
        newValue: {
          status: 'submitted',
          periodStart: day,
          periodEnd: day,
          entryCount: entryIds.length,
          ...(dto.taskId ? { taskId: dto.taskId } : {}),
          ...(dto.projectId ? { projectId: dto.projectId } : {}),
          ...(dto.clientId ? { clientId: dto.clientId } : {}),
          ...(dto.pendingAll ? { pendingAll: true } : {}),
          ...(dto.entryIds?.length ? { entryIds: dto.entryIds } : {}),
        },
      });

      periodIds.push(period.id);
      submittedEntryCount += entryIds.length;
    }

    if (submittedEntryCount === 0) {
      throw new BadRequestException(
        this.emptySubmitMessage(dto, plan.skipped),
      );
    }

    const periods = await this.prisma.timesheetPeriod.findMany({
      where: { id: { in: periodIds }, organisationId },
      include: this.periodInclude(),
    });

    return {
      ...this.toSubmitSummary({
        ...plan,
        eligible: submittedEntries,
        groups: this.groupSubmitPreview(submittedEntries),
        submittedEntryCount,
        submittedMinutes,
      }),
      periods: periods.map((p) => this.toResponse(p)),
      period: periods[0] ? this.toResponse(periods[0]) : null,
    };
  }

  private emptySubmitMessage(
    dto: SubmitTimesheetDto,
    skipped: SubmitSkipped[],
  ): string {
    if (skipped.some((s) => s.reason === 'org_lock')) {
      return 'No eligible draft time to submit after organisation lock date.';
    }
    if (skipped.some((s) => s.reason === 'period_conflict')) {
      return 'No eligible draft time to submit — selected days are already submitted or approved.';
    }
    if (dto.taskId) return 'No draft time for this task to submit';
    if (dto.projectId) return 'No draft time for this project to submit';
    if (dto.clientId) return 'No draft time for this client to submit';
    if (dto.entryIds?.length) return 'No draft time for the selected entries';
    return 'Log at least one time entry before submitting';
  }

  private submitLineFilter(
    dto: SubmitTimesheetDto,
  ): Prisma.TimeLineWhereInput {
    const filter: Prisma.TimeLineWhereInput = {};
    if (dto.taskId) filter.taskId = dto.taskId;
    if (dto.projectId) filter.projectId = dto.projectId;
    if (dto.clientId) {
      filter.project = { clientId: dto.clientId };
    }
    return filter;
  }

  private async planSubmit(
    organisationId: string,
    userId: string,
    dto: SubmitTimesheetDto,
  ): Promise<SubmitPlan> {
    const pendingAll = dto.pendingAll === true;
    if (!pendingAll) {
      if (!dto.periodStart || !dto.periodEnd) {
        throw new BadRequestException(
          'periodStart and periodEnd are required unless pendingAll is true',
        );
      }
      this.assertRange(dto.periodStart, dto.periodEnd);
    }

    const org = await this.prisma.organisation.findUnique({
      where: { id: organisationId },
      select: { timesheetLockBefore: true },
    });
    const lockYmd = org?.timesheetLockBefore
      ? org.timesheetLockBefore.toISOString().slice(0, 10)
      : null;

    const today = new Date().toISOString().slice(0, 10);
    let rangeStartYmd = pendingAll
      ? lockYmd ?? '1970-01-01'
      : dto.periodStart!.slice(0, 10);
    let rangeEndYmd = pendingAll ? today : dto.periodEnd!.slice(0, 10);

    if (lockYmd && rangeStartYmd < lockYmd) {
      rangeStartYmd = lockYmd;
    }
    if (rangeEndYmd < rangeStartYmd) {
      return {
        rangeStart: rangeStartYmd,
        rangeEnd: rangeEndYmd,
        lockYmd,
        runningCount: 0,
        eligible: [],
        skipped: [
          {
            reason: 'org_lock',
            count: 0,
            dates: [],
          },
        ],
        groups: [],
      };
    }

    const start = this.dateOnly(rangeStartYmd);
    const end = this.dateOnly(rangeEndYmd);

    const lineSome: Prisma.TimeLineWhereInput = {
      status: { in: ['draft', 'rejected'] },
      ...this.submitLineFilter(dto),
    };

    const draftWhere: Prisma.TimeEntryWhereInput = {
      organisationId,
      userId,
      entryDate: { gte: start, lte: end },
      status: { in: ['draft', 'rejected'] },
      ...(dto.entryIds?.length ? { id: { in: dto.entryIds } } : {}),
      ...(dto.taskId || dto.projectId || dto.clientId
        ? { timeLines: { some: lineSome } }
        : {}),
    };

    const drafts = await this.prisma.timeEntry.findMany({
      where: draftWhere,
      select: {
        id: true,
        entryDate: true,
        endTime: true,
        timeLines: {
          where: {
            status: { in: ['draft', 'rejected'] },
            ...this.submitLineFilter(dto),
          },
          select: {
            id: true,
            durationMinutes: true,
            taskId: true,
            projectId: true,
            clientId: true,
            description: true,
            task: { select: { id: true, name: true } },
            project: {
              select: {
                id: true,
                name: true,
                clientId: true,
                client: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
      orderBy: [{ entryDate: 'asc' }, { startTime: 'asc' }],
    });

    const skipped: SubmitSkipped[] = [];
    const lockedBefore: string[] = [];
    const eligibleRaw: SubmitEligibleEntry[] = [];

    for (const entry of drafts) {
      const day = entry.entryDate.toISOString().slice(0, 10);
      if (lockYmd && day < lockYmd) {
        lockedBefore.push(day);
        continue;
      }
      if (entry.timeLines.length === 0) continue;
      const minutes = entry.timeLines.reduce(
        (sum, l) => sum + (l.durationMinutes ?? 0),
        0,
      );
      const projectIds = [
        ...new Set(entry.timeLines.map((l) => l.projectId ?? null)),
      ];
      eligibleRaw.push({
        id: entry.id,
        entryDate: day,
        minutes,
        projectIds,
        running: entry.endTime == null,
        lines: entry.timeLines.map((l) => ({
          id: l.id,
          minutes: l.durationMinutes ?? 0,
          description: l.description,
          taskId: l.taskId,
          taskName: l.task?.name ?? (l.taskId ? 'Task' : 'No task'),
          projectId: l.projectId,
          projectName:
            l.project?.name ?? (l.projectId ? 'Project' : 'No project'),
          clientId:
            l.project?.client?.id ??
            l.project?.clientId ??
            l.clientId ??
            null,
          clientName:
            l.project?.client?.name?.trim() ||
            (l.clientId ? 'Client' : null),
        })),
      });
    }

    if (lockedBefore.length > 0) {
      skipped.push({
        reason: 'org_lock',
        count: lockedBefore.length,
        dates: [...new Set(lockedBefore)].sort(),
      });
    }

    // Pre-check period conflicts per day (exclude matching day period id).
    const conflictSkippedDates: string[] = [];
    const eligible: SubmitEligibleEntry[] = [];
    const days = [...new Set(eligibleRaw.map((e) => e.entryDate))].sort();
    const conflictByDay = new Map<string, boolean>();
    for (const day of days) {
      const dayDate = this.dateOnly(day);
      const existing = await this.prisma.timesheetPeriod.findFirst({
        where: {
          organisationId,
          userId,
          periodStart: dayDate,
          periodEnd: dayDate,
        },
        select: { id: true, status: true },
      });
      if (existing?.status === 'locked') {
        conflictByDay.set(day, true);
        continue;
      }
      const conflicts = await this.lockedDaysInRange(
        organisationId,
        userId,
        dayDate,
        dayDate,
        existing?.id,
      );
      conflictByDay.set(day, conflicts.length > 0);
    }

    let conflictCount = 0;
    for (const entry of eligibleRaw) {
      if (conflictByDay.get(entry.entryDate)) {
        conflictCount += 1;
        conflictSkippedDates.push(entry.entryDate);
        continue;
      }
      eligible.push(entry);
    }
    if (conflictCount > 0) {
      skipped.push({
        reason: 'period_conflict',
        count: conflictCount,
        dates: [...new Set(conflictSkippedDates)].sort(),
      });
    }

    const runningCount = eligibleRaw.filter((e) => e.running).length;
    const groups = this.groupSubmitPreview(eligible);

    return {
      rangeStart: rangeStartYmd,
      rangeEnd: rangeEndYmd,
      lockYmd,
      runningCount,
      eligible,
      skipped,
      groups,
    };
  }

  private groupSubmitPreview(
    eligible: SubmitEligibleEntry[],
  ): SubmitPreviewGroup[] {
    type Acc = {
      clientId: string | null;
      clientName: string;
      projects: Map<
        string,
        {
          projectId: string | null;
          projectName: string;
          tasks: Map<
            string,
            {
              taskId: string | null;
              taskName: string;
              entryCount: number;
              minutes: number;
            }
          >;
          entryCount: number;
          minutes: number;
        }
      >;
      entryCount: number;
      minutes: number;
    };

    const clients = new Map<string, Acc>();
    const seenEntries = new Set<string>();

    for (const entry of eligible) {
      for (const line of entry.lines) {
        const clientKey = line.clientId ?? '__none__';
        let client = clients.get(clientKey);
        if (!client) {
          client = {
            clientId: line.clientId,
            clientName: line.clientName ?? 'No client',
            projects: new Map(),
            entryCount: 0,
            minutes: 0,
          };
          clients.set(clientKey, client);
        }
        const projectKey = line.projectId ?? '__none__';
        let project = client.projects.get(projectKey);
        if (!project) {
          project = {
            projectId: line.projectId,
            projectName: line.projectName,
            tasks: new Map(),
            entryCount: 0,
            minutes: 0,
          };
          client.projects.set(projectKey, project);
        }
        const taskKey = line.taskId ?? '__none__';
        let task = project.tasks.get(taskKey);
        if (!task) {
          task = {
            taskId: line.taskId,
            taskName: line.taskName,
            entryCount: 0,
            minutes: 0,
          };
          project.tasks.set(taskKey, task);
        }
        task.minutes += line.minutes;
        project.minutes += line.minutes;
        client.minutes += line.minutes;

        const entryKey = `${entry.id}:${projectKey}:${taskKey}`;
        if (!seenEntries.has(entryKey)) {
          seenEntries.add(entryKey);
          task.entryCount += 1;
          project.entryCount += 1;
          client.entryCount += 1;
        }
      }
    }

    return [...clients.values()]
      .sort((a, b) => b.minutes - a.minutes)
      .map((c) => ({
        clientId: c.clientId,
        clientName: c.clientName,
        entryCount: c.entryCount,
        minutes: c.minutes,
        projects: [...c.projects.values()]
          .sort((a, b) => b.minutes - a.minutes)
          .map((p) => ({
            projectId: p.projectId,
            projectName: p.projectName,
            entryCount: p.entryCount,
            minutes: p.minutes,
            tasks: [...p.tasks.values()]
              .sort((a, b) => b.minutes - a.minutes)
              .map((t) => ({
                taskId: t.taskId,
                taskName: t.taskName,
                entryCount: t.entryCount,
                minutes: t.minutes,
              })),
          })),
      }));
  }

  private toSubmitSummary(plan: SubmitPlan & {
    submittedEntryCount?: number;
    submittedMinutes?: number;
  }) {
    const entryCount = plan.eligible.length;
    const minutes = plan.eligible.reduce((sum, e) => sum + e.minutes, 0);
    return {
      rangeStart: plan.rangeStart,
      rangeEnd: plan.rangeEnd,
      lockYmd: plan.lockYmd,
      runningCount: plan.runningCount,
      entryCount,
      minutes,
      canSubmit: entryCount > 0 && plan.runningCount === 0,
      skipped: plan.skipped,
      groups: plan.groups,
      entryIds: plan.eligible.map((e) => e.id),
      submittedEntryCount: plan.submittedEntryCount ?? entryCount,
      submittedMinutes: plan.submittedMinutes ?? minutes,
    };
  }

  async listPending(
    organisationId: string,
    membership: AuthMembership,
    query: ListPendingQueryDto = {},
  ) {
    const scope = scopeFor(membership.permissions, 'timesheet', 'approve');
    if (!scope) {
      throw new ForbiddenException('You cannot approve timesheets');
    }

    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 15;

    const projectFilter: Prisma.ProjectWhereInput = {
      ...(scope === 'managed' ? { ownerId: membership.id } : {}),
      ...(query.clientId ? { clientId: query.clientId } : {}),
    };

    const where: Prisma.TimesheetPeriodSliceWhereInput = {
      organisationId,
      status: 'submitted',
      timesheetPeriod: { status: 'submitted' },
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(Object.keys(projectFilter).length > 0
        ? { project: projectFilter }
        : {}),
    };

    const q = query.q?.trim();
    if (q) {
      where.AND = [
        {
          OR: [
            {
              timesheetPeriod: {
                user: { name: { contains: q, mode: 'insensitive' } },
              },
            },
            {
              timesheetPeriod: {
                user: { email: { contains: q, mode: 'insensitive' } },
              },
            },
            { project: { name: { contains: q, mode: 'insensitive' } } },
            {
              project: {
                client: { name: { contains: q, mode: 'insensitive' } },
              },
            },
          ],
        },
      ];
    }

    const orderBy: Prisma.TimesheetPeriodSliceOrderByWithRelationInput[] = [
      { timesheetPeriod: { periodStart: 'desc' } },
      { createdAt: 'desc' },
    ];

    const [total, submittedSlices] = await this.prisma.$transaction([
      this.prisma.timesheetPeriodSlice.count({ where }),
      this.prisma.timesheetPeriodSlice.findMany({
        where,
        include: {
          project: {
            select: {
              id: true,
              name: true,
              client: { select: { id: true, name: true } },
            },
          },
          timesheetPeriod: { include: this.periodInclude() },
        },
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const data = [];
    for (const slice of submittedSlices) {
      const period = slice.timesheetPeriod as PeriodWithApprovals;

      const review = await this.buildPeriodReview(
        organisationId,
        period.userId,
        period.periodStart,
        period.periodEnd,
        slice.projectId,
      );
      const managerContext = await this.managerContextForUser(
        organisationId,
        period.userId,
      );
      const periodKind = this.periodKind(
        period.periodStart,
        period.periodEnd,
      );
      const projectName =
        slice.project?.name ??
        (slice.projectId ? 'Project' : 'No project');
      const sliceClientName =
        slice.project?.client?.name?.trim() ||
        review.projects[0]?.clientName ||
        null;
      data.push({
        ...this.toResponse(period),
        id: slice.id,
        periodId: period.id,
        sliceId: slice.id,
        projectId: slice.projectId,
        projectName,
        clientId: slice.project?.client?.id ?? review.projects[0]?.clientId ?? null,
        clientName: sliceClientName,
        ...review,
        periodKind,
        managerMembershipId: managerContext.managerMembershipId,
        managerName: managerContext.managerName,
      });
    }

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      view: scope === 'all' ? 'org' : 'managed',
    };
  }

  /**
   * Manager feedback FIX 2 — org-wide log for admin/owner (scope `all`).
   * Requester → approver, period, hours, status, submitted/decided timestamps.
   */
  async listApprovalsLog(
    organisationId: string,
    membership: AuthMembership,
    query: ApprovalsLogQueryDto,
  ) {
    const scope = scopeFor(membership.permissions, 'timesheet', 'approve');
    if (scope !== 'all') {
      throw new ForbiddenException(
        'The org-wide approvals log is available to admin and owner only',
      );
    }

    const statusFilter = query.status ?? 'all';
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 50;

    const periodDateFilter: Prisma.TimesheetPeriodWhereInput = {};
    if (query.dateFrom || query.dateTo) {
      const from = query.dateFrom
        ? this.dateOnly(query.dateFrom)
        : undefined;
      const to = query.dateTo ? this.dateOnly(query.dateTo) : undefined;
      if (from && to) {
        periodDateFilter.OR = [
          { periodStart: { gte: from, lte: to } },
          { periodEnd: { gte: from, lte: to } },
          {
            AND: [{ periodStart: { lte: from } }, { periodEnd: { gte: to } }],
          },
        ];
      } else if (from) {
        periodDateFilter.periodEnd = { gte: from };
      } else if (to) {
        periodDateFilter.periodStart = { lte: to };
      }
    }

    const where: Prisma.TimesheetPeriodSliceWhereInput = {
      organisationId,
      status:
        statusFilter === 'all'
          ? { in: ['submitted', 'approved', 'rejected'] }
          : statusFilter,
      timesheetPeriod: {
        organisationId,
        ...(query.userId ? { userId: query.userId } : {}),
        ...periodDateFilter,
      },
    };

    const q = query.q?.trim();
    if (q) {
      where.AND = [
        {
          OR: [
            {
              timesheetPeriod: {
                user: { name: { contains: q, mode: 'insensitive' } },
              },
            },
            {
              timesheetPeriod: {
                user: { email: { contains: q, mode: 'insensitive' } },
              },
            },
            { project: { name: { contains: q, mode: 'insensitive' } } },
          ],
        },
      ];
    }

    const [total, slices] = await Promise.all([
      this.prisma.timesheetPeriodSlice.count({ where }),
      this.prisma.timesheetPeriodSlice.findMany({
        where,
        include: {
          project: {
            select: {
              id: true,
              name: true,
              ownerId: true,
              owner: {
                select: {
                  id: true,
                  user: { select: { name: true, email: true } },
                },
              },
            },
          },
          timesheetPeriod: {
            include: {
              user: { select: { id: true, name: true, email: true } },
            },
          },
        },
        orderBy: [
          { timesheetPeriod: { submittedAt: 'desc' } },
          { decidedAt: 'desc' },
          { createdAt: 'desc' },
        ],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    if (slices.length === 0) {
      return {
        data: [],
        total,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      };
    }

    const sliceIds = slices.map((s) => s.id);
    const decisions = await this.prisma.approval.findMany({
      where: {
        organisationId,
        timesheetPeriodSliceId: { in: sliceIds },
      },
      orderBy: { decidedAt: 'desc' },
      select: {
        timesheetPeriodSliceId: true,
        decision: true,
        decidedAt: true,
        approverId: true,
        reason: true,
        approver: {
          select: {
            id: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    });
    const decisionBySlice = new Map<string, (typeof decisions)[number]>();
    for (const d of decisions) {
      if (!d.timesheetPeriodSliceId) continue;
      if (!decisionBySlice.has(d.timesheetPeriodSliceId)) {
        decisionBySlice.set(d.timesheetPeriodSliceId, d);
      }
    }

    const userIds = [
      ...new Set(slices.map((s) => s.timesheetPeriod.userId)),
    ];
    const datedSlices = slices.filter(
      (s) => s.timesheetPeriod.periodStart && s.timesheetPeriod.periodEnd,
    );
    let durationByKey = new Map<string, number>();
    if (datedSlices.length > 0) {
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
      const lines = await this.prisma.timeLine.findMany({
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
      durationByKey = new Map();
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
    }

    const managerByUser = new Map<string, string | null>();
    for (const userId of userIds) {
      const ctx = await this.managerContextForUser(organisationId, userId);
      managerByUser.set(userId, ctx.managerName);
    }

    const data = slices.map((slice) => {
      const period = slice.timesheetPeriod;
      const decision = decisionBySlice.get(slice.id);
      const durationKey =
        period.periodStart && period.periodEnd
          ? `${period.userId}|${slice.projectId ?? 'null'}|${period.periodStart.toISOString()}|${period.periodEnd.toISOString()}`
          : null;
      const durationMinutes = durationKey
        ? (durationByKey.get(durationKey) ?? 0)
        : 0;

      const expectedApprover =
        slice.project?.owner?.user.name ||
        slice.project?.owner?.user.email ||
        managerByUser.get(period.userId) ||
        null;

      const decidedApproverId = decision?.approverId ?? null;
      const decidedApproverName = decision?.approver
        ? decision.approver.user.name ||
          decision.approver.user.email ||
          null
        : null;

      return {
        sliceId: slice.id,
        periodId: period.id,
        status: slice.status,
        projectId: slice.projectId,
        projectName: slice.project?.name ?? 'No project',
        requesterUserId: period.userId,
        requesterName: period.user.name || period.user.email,
        requesterEmail: period.user.email,
        approverMembershipId:
          decidedApproverId ?? slice.project?.ownerId ?? null,
        approverName: decidedApproverName ?? expectedApprover,
        periodStart: period.periodStart
          ? period.periodStart.toISOString().slice(0, 10)
          : null,
        periodEnd: period.periodEnd
          ? period.periodEnd.toISOString().slice(0, 10)
          : null,
        durationMinutes,
        submittedAt: period.submittedAt
          ? period.submittedAt.toISOString()
          : null,
        decidedAt: (decision?.decidedAt ?? slice.decidedAt)
          ? (decision?.decidedAt ?? slice.decidedAt)!.toISOString()
          : null,
        decision: decision?.decision ?? null,
        reason: decision?.reason ?? null,
      };
    });

    return {
      data,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async bulkDecide(
    organisationId: string,
    membership: AuthMembership,
    dto: {
      action: 'approve' | 'reject';
      sliceIds: string[];
      reason?: string;
    },
  ) {
    if (dto.action === 'reject') {
      const reason = dto.reason?.trim() ?? '';
      if (reason.length < 3) {
        throw new BadRequestException(
          'Rejection reason is required (at least 3 characters)',
        );
      }
    }

    const succeeded: string[] = [];
    const failed: Array<{ id: string; message: string }> = [];

    for (const sliceId of dto.sliceIds) {
      try {
        if (dto.action === 'approve') {
          await this.approve(organisationId, membership, sliceId);
        } else {
          await this.reject(organisationId, membership, sliceId, {
            reason: dto.reason!.trim(),
          });
        }
        succeeded.push(sliceId);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Could not decide this slice';
        failed.push({ id: sliceId, message });
      }
    }

    return { succeeded, failed };
  }

  async approve(
    organisationId: string,
    membership: AuthMembership,
    sliceId: string,
  ) {
    const slice = await this.findSliceOrThrow(organisationId, sliceId);
    const period = slice.timesheetPeriod;
    await this.assertSliceAwaitingDecision(organisationId, slice, period);
    if (period.status !== 'submitted') {
      throw new BadRequestException(
        `Period is not awaiting approval (current: ${period.status})`,
      );
    }
    if (
      !(await this.canApproveSlice(organisationId, membership, {
        projectId: slice.projectId,
        userId: period.userId,
      }))
    ) {
      throw new ForbiddenException(
        'You are not the approver for this project slice',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const entryIds = await this.applySliceDecisionToLines(
        tx,
        organisationId,
        period,
        slice.projectId,
        'approved',
      );
      for (const entryId of entryIds) {
        await this.syncEntryStatusFromLines(tx, organisationId, entryId);
      }
      await this.syncSliceStatusFromLines(tx, organisationId, slice, period);

      await tx.approval.create({
        data: {
          organisationId,
          timesheetPeriodId: period.id,
          timesheetPeriodSliceId: slice.id,
          approverId: membership.id,
          decision: 'approved',
          decidedAt: new Date(),
        },
      });

      return this.syncPeriodStatusFromSlices(tx, organisationId, period);
    });

    await this.audit.writeAudit({
      organisationId,
      actorMembershipId: membership.id,
      entityType: ENTITY_TYPE,
      entityId: period.id,
      action: 'approve',
      oldValue: { status: period.status, sliceId: slice.id },
      newValue: { status: updated.status, sliceId: slice.id },
    });

    const full = await this.prisma.timesheetPeriod.findFirstOrThrow({
      where: { id: updated.id },
      include: this.periodInclude(),
    });
    return this.toResponse(full);
  }

  async reject(
    organisationId: string,
    membership: AuthMembership,
    sliceId: string,
    dto: RejectTimesheetDto,
  ) {
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException('Rejection reason is required');
    }

    const slice = await this.findSliceOrThrow(organisationId, sliceId);
    const period = slice.timesheetPeriod;
    await this.assertSliceAwaitingDecision(organisationId, slice, period);
    if (period.status !== 'submitted') {
      throw new BadRequestException(
        `Period is not awaiting approval (current: ${period.status})`,
      );
    }
    if (
      !(await this.canApproveSlice(organisationId, membership, {
        projectId: slice.projectId,
        userId: period.userId,
      }))
    ) {
      throw new ForbiddenException(
        'You are not the approver for this project slice',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const entryIds = await this.applySliceDecisionToLines(
        tx,
        organisationId,
        period,
        slice.projectId,
        'rejected',
      );
      for (const entryId of entryIds) {
        await this.syncEntryStatusFromLines(tx, organisationId, entryId);
      }
      await this.syncSliceStatusFromLines(tx, organisationId, slice, period);

      await tx.approval.create({
        data: {
          organisationId,
          timesheetPeriodId: period.id,
          timesheetPeriodSliceId: slice.id,
          approverId: membership.id,
          decision: 'rejected',
          reason,
          decidedAt: new Date(),
        },
      });

      return this.syncPeriodStatusFromSlices(tx, organisationId, period);
    });

    await this.audit.writeAudit({
      organisationId,
      actorMembershipId: membership.id,
      entityType: ENTITY_TYPE,
      entityId: period.id,
      action: 'reject',
      oldValue: { status: period.status, sliceId: slice.id },
      newValue: { status: updated.status, reason, sliceId: slice.id },
    });

    const full = await this.prisma.timesheetPeriod.findFirstOrThrow({
      where: { id: updated.id },
      include: this.periodInclude(),
    });
    return this.toResponse(full);
  }

  async approveLine(
    organisationId: string,
    membership: AuthMembership,
    sliceId: string,
    lineId: string,
  ) {
    const slice = await this.findSliceOrThrow(organisationId, sliceId);
    const period = slice.timesheetPeriod;
    if (period.status !== 'submitted') {
      throw new BadRequestException(
        `Period is not awaiting approval (current: ${period.status})`,
      );
    }
    if (!period.periodStart || !period.periodEnd) {
      throw new BadRequestException('Period has no date range');
    }
    if (
      !(await this.canApproveSlice(organisationId, membership, {
        projectId: slice.projectId,
        userId: period.userId,
      }))
    ) {
      throw new ForbiddenException(
        'You are not the approver for this project slice',
      );
    }

    const line = await this.prisma.timeLine.findFirst({
      where: {
        id: lineId,
        organisationId,
        status: 'submitted',
        projectId: slice.projectId,
        timeEntry: {
          userId: period.userId,
          entryDate: {
            gte: period.periodStart,
            lte: period.periodEnd,
          },
        },
      },
    });
    if (!line) {
      throw new NotFoundException(
        'Submitted time line not found in this slice',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.timeLine.update({
        where: { id: line.id },
        data: { status: 'approved' },
      });
      await this.syncEntryStatusFromLines(tx, organisationId, line.timeEntryId);
      await this.syncSliceStatusFromLines(tx, organisationId, slice, period);

      await tx.approval.create({
        data: {
          organisationId,
          timesheetPeriodId: period.id,
          timesheetPeriodSliceId: slice.id,
          approverId: membership.id,
          decision: 'approved',
          decidedAt: new Date(),
        },
      });

      return this.syncPeriodStatusFromSlices(tx, organisationId, period);
    });

    await this.audit.writeAudit({
      organisationId,
      actorMembershipId: membership.id,
      entityType: ENTITY_TYPE,
      entityId: period.id,
      action: 'approve',
      oldValue: { status: period.status, sliceId: slice.id, lineId },
      newValue: { status: updated.status, sliceId: slice.id, lineId },
    });

    const full = await this.prisma.timesheetPeriod.findFirstOrThrow({
      where: { id: updated.id },
      include: this.periodInclude(),
    });
    return this.toResponse(full);
  }

  async rejectLine(
    organisationId: string,
    membership: AuthMembership,
    sliceId: string,
    lineId: string,
    dto: RejectTimesheetDto,
  ) {
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException('Rejection reason is required');
    }

    const slice = await this.findSliceOrThrow(organisationId, sliceId);
    const period = slice.timesheetPeriod;
    if (period.status !== 'submitted') {
      throw new BadRequestException(
        `Period is not awaiting approval (current: ${period.status})`,
      );
    }
    if (!period.periodStart || !period.periodEnd) {
      throw new BadRequestException('Period has no date range');
    }
    if (
      !(await this.canApproveSlice(organisationId, membership, {
        projectId: slice.projectId,
        userId: period.userId,
      }))
    ) {
      throw new ForbiddenException(
        'You are not the approver for this project slice',
      );
    }

    const line = await this.prisma.timeLine.findFirst({
      where: {
        id: lineId,
        organisationId,
        status: 'submitted',
        projectId: slice.projectId,
        timeEntry: {
          userId: period.userId,
          entryDate: {
            gte: period.periodStart,
            lte: period.periodEnd,
          },
        },
      },
    });
    if (!line) {
      throw new NotFoundException(
        'Submitted time line not found in this slice',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.timeLine.update({
        where: { id: line.id },
        data: { status: 'rejected' },
      });
      await this.syncEntryStatusFromLines(tx, organisationId, line.timeEntryId);
      await this.syncSliceStatusFromLines(tx, organisationId, slice, period);

      await tx.approval.create({
        data: {
          organisationId,
          timesheetPeriodId: period.id,
          timesheetPeriodSliceId: slice.id,
          approverId: membership.id,
          decision: 'rejected',
          reason,
          decidedAt: new Date(),
        },
      });

      return this.syncPeriodStatusFromSlices(tx, organisationId, period);
    });

    await this.audit.writeAudit({
      organisationId,
      actorMembershipId: membership.id,
      entityType: ENTITY_TYPE,
      entityId: period.id,
      action: 'reject',
      oldValue: { status: period.status, sliceId: slice.id, lineId },
      newValue: { status: updated.status, reason, sliceId: slice.id, lineId },
    });

    const full = await this.prisma.timesheetPeriod.findFirstOrThrow({
      where: { id: updated.id },
      include: this.periodInclude(),
    });
    return this.toResponse(full);
  }

  /**
   * Block creates when the day is hard-locked (period) or before the org cutoff.
   * Approved periods stay open for new draft entries (re-submit later).
   */
  async assertDateUnlocked(
    organisationId: string,
    userId: string,
    entryDate: Date | string,
  ): Promise<void> {
    const dayYmd =
      typeof entryDate === 'string'
        ? entryDate.slice(0, 10)
        : entryDate.toISOString().slice(0, 10);
    const day = this.dateOnly(dayYmd);

    const locked = await this.prisma.timesheetPeriod.findFirst({
      where: {
        organisationId,
        userId,
        status: 'locked',
        periodStart: { lte: day },
        periodEnd: { gte: day },
      },
      select: { id: true, status: true },
    });

    if (locked) {
      throw new ForbiddenException(
        'This date is locked and cannot accept new time entries.',
      );
    }

    await this.assertOrgTimesheetLock(organisationId, dayYmd);
  }

  /** Dates strictly before organisation.timesheetLockBefore are locked. */
  private async assertOrgTimesheetLock(
    organisationId: string,
    dayYmd: string,
  ): Promise<void> {
    const org = await this.prisma.organisation.findUnique({
      where: { id: organisationId },
      select: { timesheetLockBefore: true },
    });
    if (!org?.timesheetLockBefore) return;

    const lockYmd = org.timesheetLockBefore.toISOString().slice(0, 10);
    if (dayYmd < lockYmd) {
      throw new ForbiddenException(
        `Dates before ${lockYmd} are locked by organisation settings.`,
      );
    }
  }

  async assertEntryUnlocked(
    organisationId: string,
    entry: { userId: string; entryDate: Date; status: string },
  ): Promise<void> {
    if (
      entry.status === 'submitted' ||
      entry.status === 'approved' ||
      entry.status === 'locked'
    ) {
      throw new ForbiddenException(
        `This time entry is ${entry.status} and cannot be edited`,
      );
    }

    // Draft / rejected stay editable unless the day is hard-locked.
    if (entry.status === 'rejected' || entry.status === 'draft') {
      await this.assertDateUnlocked(
        organisationId,
        entry.userId,
        entry.entryDate,
      );
      return;
    }

    await this.assertDateUnlocked(
      organisationId,
      entry.userId,
      entry.entryDate,
    );
  }

  /** Project-owner PM or admin/owner. Null-project slices: admin/owner only. */
  private async canApproveSlice(
    organisationId: string,
    membership: AuthMembership,
    ctx: { projectId: string | null; userId: string },
  ): Promise<boolean> {
    const scope = scopeFor(membership.permissions, 'timesheet', 'approve');
    if (!scope) return false;
    if (scope === 'all') return true;

    if (!ctx.projectId) return false;

    const project = await this.prisma.project.findFirst({
      where: { id: ctx.projectId, organisationId },
      select: { ownerId: true },
    });
    return project?.ownerId === membership.id;
  }

  /** Unused period-level helper — same project-only rule as canApproveSlice. */
  private async canApprovePeriod(
    organisationId: string,
    membership: AuthMembership,
    _period: {
      userId: string;
      periodStart: Date | null;
      periodEnd: Date | null;
    },
  ): Promise<boolean> {
    const scope = scopeFor(membership.permissions, 'timesheet', 'approve');
    if (!scope) return false;
    if (scope === 'all') return true;
    // Managed approvers decide per project slice, not whole period
    void organisationId;
    return false;
  }

  private periodKind(
    periodStart: Date | null,
    periodEnd: Date | null,
  ): 'day' | 'week' | 'custom' {
    if (!periodStart || !periodEnd) return 'custom';
    const startKey = periodStart.toISOString().slice(0, 10);
    const endKey = periodEnd.toISOString().slice(0, 10);
    if (startKey === endKey) return 'day';
    const ms = periodEnd.getTime() - periodStart.getTime();
    const days = Math.round(ms / 86_400_000) + 1;
    if (days === 7) return 'week';
    return 'custom';
  }

  private async managerContextForUser(
    organisationId: string,
    userId: string,
  ): Promise<{
    managerMembershipId: string | null;
    managerName: string | null;
  }> {
    const subject = await this.prisma.membership.findFirst({
      where: { organisationId, userId, status: 'active' },
      select: {
        managerId: true,
        manager: {
          select: {
            id: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    });
    if (!subject?.managerId || !subject.manager) {
      return { managerMembershipId: null, managerName: null };
    }
    return {
      managerMembershipId: subject.manager.id,
      managerName:
        subject.manager.user.name || subject.manager.user.email || null,
    };
  }

  /**
   * Days in [start,end] already covered by another submitted/approved/locked period.
   */
  private async lockedDaysInRange(
    organisationId: string,
    userId: string,
    start: Date,
    end: Date,
    excludePeriodId?: string,
  ): Promise<string[]> {
    const locked = await this.prisma.timesheetPeriod.findMany({
      where: {
        organisationId,
        userId,
        status: { in: [...LOCKED_PERIOD_STATUSES] },
        periodStart: { lte: end },
        periodEnd: { gte: start },
        ...(excludePeriodId ? { id: { not: excludePeriodId } } : {}),
      },
      select: { periodStart: true, periodEnd: true },
    });

    const days: string[] = [];
    const cursor = new Date(start);
    while (cursor <= end) {
      const key = cursor.toISOString().slice(0, 10);
      const hit = locked.some((p) => {
        if (!p.periodStart || !p.periodEnd) return false;
        return p.periodStart <= cursor && p.periodEnd >= cursor;
      });
      if (hit) days.push(key);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return days;
  }

  private async findSliceOrThrow(
    organisationId: string,
    sliceId: string,
  ) {
    const slice = await this.prisma.timesheetPeriodSlice.findFirst({
      where: { id: sliceId, organisationId },
      include: { timesheetPeriod: true },
    });
    if (!slice) {
      throw new NotFoundException('Timesheet slice not found');
    }
    return slice;
  }

  /**
   * Upsert slices for projects touched by this submit.
   * Preserves approved/rejected/submitted slices for other projects on the period.
   */
  private async upsertSlicesForProjects(
    organisationId: string,
    periodId: string,
    projectIds: Array<string | null>,
  ): Promise<void> {
    const unique = [...new Set(projectIds.map((id) => id ?? null))];
    for (const projectId of unique) {
      const existing = await this.prisma.timesheetPeriodSlice.findFirst({
        where: {
          organisationId,
          timesheetPeriodId: periodId,
          projectId,
        },
      });
      if (existing) {
        if (existing.status !== 'submitted') {
          await this.prisma.timesheetPeriodSlice.update({
            where: { id: existing.id },
            data: { status: 'submitted', decidedAt: null },
          });
        }
        continue;
      }
      await this.prisma.timesheetPeriodSlice.create({
        data: {
          organisationId,
          timesheetPeriodId: periodId,
          projectId,
          status: 'submitted',
        },
      });
    }
  }

  /** @deprecated Prefer upsertSlicesForProjects for scoped submits. */
  private async rebuildSlicesForPeriod(
    organisationId: string,
    periodId: string,
    userId: string,
    start: Date,
    end: Date,
  ): Promise<void> {
    const lines = await this.prisma.timeLine.findMany({
      where: {
        organisationId,
        status: 'submitted',
        timeEntry: {
          userId,
          entryDate: { gte: start, lte: end },
        },
      },
      select: { projectId: true },
    });
    const projectIds = [...new Set(lines.map((l) => l.projectId ?? null))];
    await this.upsertSlicesForProjects(organisationId, periodId, projectIds);
  }

  private async assertSliceAwaitingDecision(
    organisationId: string,
    slice: { id: string; status: string; projectId: string | null },
    period: TimesheetPeriod,
  ): Promise<void> {
    if (slice.status === 'submitted') return;
    if (!period.periodStart || !period.periodEnd) {
      throw new BadRequestException('Period has no date range');
    }
    const submittedLineCount = await this.prisma.timeLine.count({
      where: {
        organisationId,
        status: 'submitted',
        projectId: slice.projectId,
        timeEntry: {
          userId: period.userId,
          entryDate: {
            gte: period.periodStart,
            lte: period.periodEnd,
          },
        },
      },
    });
    if (submittedLineCount === 0) {
      throw new BadRequestException(
        `Slice is not awaiting approval (current: ${slice.status})`,
      );
    }
  }

  private async applySliceDecisionToLines(
    tx: Prisma.TransactionClient,
    organisationId: string,
    period: TimesheetPeriod,
    projectId: string | null,
    nextStatus: 'approved' | 'rejected',
  ): Promise<string[]> {
    if (!period.periodStart || !period.periodEnd) return [];

    const lines = await tx.timeLine.findMany({
      where: {
        organisationId,
        status: 'submitted',
        projectId,
        timeEntry: {
          userId: period.userId,
          entryDate: { gte: period.periodStart, lte: period.periodEnd },
        },
      },
      select: { id: true, timeEntryId: true },
    });

    if (lines.length === 0) return [];

    await tx.timeLine.updateMany({
      where: { id: { in: lines.map((l) => l.id) }, organisationId },
      data: { status: nextStatus },
    });

    return [...new Set(lines.map((l) => l.timeEntryId))];
  }

  private async syncEntryStatusFromLines(
    tx: Prisma.TransactionClient,
    organisationId: string,
    entryId: string,
  ): Promise<void> {
    const entry = await tx.timeEntry.findFirst({
      where: { id: entryId, organisationId },
      select: { id: true, status: true },
    });
    if (!entry || entry.status === 'locked') return;

    const lines = await tx.timeLine.findMany({
      where: { timeEntryId: entryId, organisationId },
      select: { status: true },
    });
    if (lines.length === 0) return;

    const allApproved = lines.every((l) => l.status === 'approved');
    const anySubmitted = lines.some((l) => l.status === 'submitted');
    const anyRejected = lines.some((l) => l.status === 'rejected');

    let nextStatus: string | null = null;
    if (allApproved) nextStatus = 'approved';
    else if (!anySubmitted && anyRejected) nextStatus = 'rejected';
    else if (anySubmitted) nextStatus = 'submitted';

    if (nextStatus && nextStatus !== entry.status) {
      await tx.timeEntry.update({
        where: { id: entryId },
        data: { status: nextStatus },
      });
    }
  }

  private async syncSliceStatusFromLines(
    tx: Prisma.TransactionClient,
    organisationId: string,
    slice: { id: string; projectId: string | null; status: string },
    period: TimesheetPeriod,
  ): Promise<void> {
    if (!period.periodStart || !period.periodEnd) return;

    const lines = await tx.timeLine.findMany({
      where: {
        organisationId,
        projectId: slice.projectId,
        timeEntry: {
          userId: period.userId,
          entryDate: { gte: period.periodStart, lte: period.periodEnd },
        },
      },
      select: { status: true },
    });

    const allApproved =
      lines.length > 0 && lines.every((l) => l.status === 'approved');
    const anySubmitted = lines.some((l) => l.status === 'submitted');
    const anyRejected = lines.some((l) => l.status === 'rejected');

    let nextStatus: string;
    if (allApproved) nextStatus = 'approved';
    else if (!anySubmitted && anyRejected) nextStatus = 'rejected';
    else nextStatus = 'submitted';

    const data: { status: string; decidedAt?: Date } = { status: nextStatus };
    if (slice.status === 'submitted' && nextStatus !== 'submitted') {
      data.decidedAt = new Date();
    }

    await tx.timesheetPeriodSlice.update({
      where: { id: slice.id },
      data,
    });
  }

  private async syncPeriodStatusFromSlices(
    tx: Prisma.TransactionClient,
    organisationId: string,
    period: TimesheetPeriod,
  ): Promise<TimesheetPeriod> {
    const slices = await tx.timesheetPeriodSlice.findMany({
      where: { timesheetPeriodId: period.id, organisationId },
    });

    if (slices.length === 0) {
      return period;
    }

    const allApproved = slices.every((s) => s.status === 'approved');
    const anySubmitted = slices.some((s) => s.status === 'submitted');
    const anyRejected = slices.some((s) => s.status === 'rejected');

    if (allApproved) {
      await tx.timesheetPeriod.update({
        where: { id: period.id },
        data: { status: 'approved' },
      });
    } else if (anyRejected && !anySubmitted) {
      await tx.timesheetPeriod.update({
        where: { id: period.id },
        data: { status: 'rejected' },
      });
    } else {
      await tx.timesheetPeriod.update({
        where: { id: period.id },
        data: { status: 'submitted' },
      });
    }

    return tx.timesheetPeriod.findFirstOrThrow({
      where: { id: period.id },
    });
  }

  private async entryStats(
    organisationId: string,
    userId: string,
    start: Date,
    end: Date,
  ) {
    const [entryCount, runningCount, durationAgg] = await Promise.all([
      this.prisma.timeEntry.count({
        where: {
          organisationId,
          userId,
          entryDate: { gte: start, lte: end },
        },
      }),
      this.prisma.timeEntry.count({
        where: {
          organisationId,
          userId,
          entryDate: { gte: start, lte: end },
          endTime: null,
        },
      }),
      this.prisma.timeLine.aggregate({
        where: {
          organisationId,
          timeEntry: {
            organisationId,
            userId,
            entryDate: { gte: start, lte: end },
          },
        },
        _sum: { durationMinutes: true },
      }),
    ]);

    return {
      entryCount,
      runningCount,
      durationMinutes: durationAgg._sum.durationMinutes ?? 0,
    };
  }

  private periodInclude() {
    return {
      user: { select: { id: true, email: true, name: true } },
      approvals: {
        orderBy: { createdAt: 'desc' as const },
        take: 5,
        select: {
          id: true,
          decision: true,
          reason: true,
          decidedAt: true,
          approverId: true,
          createdAt: true,
        },
      },
    } satisfies Prisma.TimesheetPeriodInclude;
  }

  private toResponse(period: PeriodWithApprovals) {
    return {
      id: period.id,
      organisationId: period.organisationId,
      userId: period.userId,
      periodStart: period.periodStart
        ? period.periodStart.toISOString().slice(0, 10)
        : null,
      periodEnd: period.periodEnd
        ? period.periodEnd.toISOString().slice(0, 10)
        : null,
      status: period.status,
      submittedAt: period.submittedAt
        ? period.submittedAt.toISOString()
        : null,
      createdAt: period.createdAt.toISOString(),
      updatedAt: period.updatedAt.toISOString(),
      user: period.user,
      approvals: period.approvals.map((a) => ({
        ...a,
        decidedAt: a.decidedAt ? a.decidedAt.toISOString() : null,
        createdAt: a.createdAt.toISOString(),
      })),
    };
  }

  /**
   * FINAL FIX 6 — totals + project→task breakdown (with day lines) for approvers.
   */
  private async buildPeriodReview(
    organisationId: string,
    userId: string,
    periodStart: Date | null,
    periodEnd: Date | null,
    filterProjectId?: string | null,
  ) {
    if (!periodStart || !periodEnd) {
      return {
        durationMinutes: 0,
        billableMinutes: 0,
        nonBillableMinutes: 0,
        entryCount: 0,
        projects: [] as Array<{
          projectId: string | null;
          projectName: string;
          clientId: string | null;
          clientName: string | null;
          durationMinutes: number;
          billableMinutes: number;
          tasks: Array<{
            taskId: string | null;
            taskName: string;
            durationMinutes: number;
            billableMinutes: number;
            descriptions: string[];
            days: Array<{
              lineId: string;
              entryId: string;
              entryDate: string;
              startTime: string | null;
              endTime: string | null;
              durationMinutes: number;
              description: string | null;
              billable: boolean;
              status: string;
              ticketId: string | null;
              ticketReference: string | null;
              ticketType: string | null;
            }>;
          }>;
        }>,
      };
    }

    const entries = await this.prisma.timeEntry.findMany({
      where: {
        organisationId,
        userId,
        entryDate: { gte: periodStart, lte: periodEnd },
      },
      include: {
        timeLines: {
          orderBy: { createdAt: 'asc' },
          include: {
            task: { select: { id: true, name: true } },
            ticket: {
              select: {
                id: true,
                reference: true,
                status: true,
                ticketType: true,
              },
            },
            project: {
              select: {
                id: true,
                name: true,
                clientId: true,
                client: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
      orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }],
    });

    type DayRow = {
      lineId: string;
      entryId: string;
      entryDate: string;
      startTime: string | null;
      endTime: string | null;
      durationMinutes: number;
      description: string | null;
      billable: boolean;
      status: string;
      ticketId: string | null;
      ticketReference: string | null;
      ticketType: string | null;
    };
    type TaskBucket = {
      taskId: string | null;
      taskName: string;
      durationMinutes: number;
      billableMinutes: number;
      descriptions: Set<string>;
      days: DayRow[];
    };
    type ProjectBucket = {
      projectId: string | null;
      projectName: string;
      clientId: string | null;
      clientName: string | null;
      durationMinutes: number;
      billableMinutes: number;
      tasks: Map<string, TaskBucket>;
    };

    const projects = new Map<string, ProjectBucket>();
    let durationMinutes = 0;
    let billableMinutes = 0;
    let entryCount = 0;
    const entriesWithLines = new Set<string>();

    for (const entry of entries) {
      const entryDate = entry.entryDate.toISOString().slice(0, 10);
      for (const line of entry.timeLines) {
        const projectId = line.projectId ?? line.project?.id ?? null;
        if (
          filterProjectId !== undefined &&
          projectId !== filterProjectId
        ) {
          continue;
        }

        entriesWithLines.add(entry.id);
        const mins = line.durationMinutes ?? 0;
        durationMinutes += mins;
        if (line.billable) billableMinutes += mins;

        const projectKey = projectId ?? '__none__';
        const projectName =
          line.project?.name ?? (projectId ? 'Project' : 'No project');
        const clientId =
          line.project?.client?.id ?? line.project?.clientId ?? null;
        const clientName =
          line.project?.client?.name?.trim() ||
          (clientId ? 'Client' : null);

        let project = projects.get(projectKey);
        if (!project) {
          project = {
            projectId,
            projectName,
            clientId,
            clientName,
            durationMinutes: 0,
            billableMinutes: 0,
            tasks: new Map(),
          };
          projects.set(projectKey, project);
        }
        project.durationMinutes += mins;
        if (line.billable) project.billableMinutes += mins;

        const taskId = line.taskId ?? line.task?.id ?? null;
        const taskKey = taskId ?? '__none__';
        const taskName = line.task?.name ?? (taskId ? 'Task' : 'No task');

        let task = project.tasks.get(taskKey);
        if (!task) {
          task = {
            taskId,
            taskName,
            durationMinutes: 0,
            billableMinutes: 0,
            descriptions: new Set(),
            days: [],
          };
          project.tasks.set(taskKey, task);
        }
        task.durationMinutes += mins;
        if (line.billable) task.billableMinutes += mins;
        const note = line.description?.trim();
        if (note) task.descriptions.add(note);
        task.days.push({
          lineId: line.id,
          entryId: entry.id,
          entryDate,
          startTime: entry.startTime?.toISOString() ?? null,
          endTime: entry.endTime?.toISOString() ?? null,
          durationMinutes: mins,
          description: note || null,
          billable: line.billable,
          status: line.status,
          ticketId: line.ticketId ?? line.ticket?.id ?? null,
          ticketReference: line.ticket?.reference ?? null,
          ticketType: line.ticket?.ticketType ?? line.ticketType ?? null,
        });
      }
    }

    const projectList = [...projects.values()]
      .sort((a, b) => b.durationMinutes - a.durationMinutes)
      .map((p) => ({
        projectId: p.projectId,
        projectName: p.projectName,
        clientId: p.clientId,
        clientName: p.clientName,
        durationMinutes: p.durationMinutes,
        billableMinutes: p.billableMinutes,
        tasks: [...p.tasks.values()]
          .sort((a, b) => b.durationMinutes - a.durationMinutes)
          .map((t) => ({
            taskId: t.taskId,
            taskName: t.taskName,
            durationMinutes: t.durationMinutes,
            billableMinutes: t.billableMinutes,
            descriptions: [...t.descriptions],
            days: t.days,
          })),
      }));

    return {
      durationMinutes,
      billableMinutes,
      nonBillableMinutes: durationMinutes - billableMinutes,
      entryCount:
        filterProjectId !== undefined
          ? entriesWithLines.size
          : entries.length,
      projects: projectList,
    };
  }

  private dateOnly(isoDate: string): Date {
    return new Date(`${isoDate.slice(0, 10)}T00:00:00.000Z`);
  }

  private assertRange(periodStart: string, periodEnd: string): void {
    if (new Date(periodEnd) < new Date(periodStart)) {
      throw new BadRequestException('periodEnd cannot be before periodStart');
    }
  }
}
