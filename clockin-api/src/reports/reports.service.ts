import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthMembership } from '../auth/auth.types';
import { can, scopeFor } from '../auth/permissions';
import { VisibilityService } from '../auth/visibility.service';
import {
  buildPaginatedResult,
  PaginatedResult,
  resolvePagination,
} from '../common/pagination';
import { mapPrismaError } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { RatesService } from '../rates/rates.service';
import { DepartmentsService } from '../departments/departments.service';
import {
  loadSliceDetail,
  sliceMinutesKey,
  sumSliceMinutes,
} from '../timesheets/slice-detail';
import { utilisationFromHours } from '../utilisation/utilisation-math';
import {
  ReportApprovalsQueryDto,
  ReportBudgetQueryDto,
  ReportCrQueryDto,
  ReportDetailedQueryDto,
  ReportSummaryQueryDto,
  ReportUtilisationQueryDto,
  resolveIds,
} from './dto/report-query.dto';

type LineForReport = {
  id: string;
  organisationId: string;
  durationMinutes: number;
  billable: boolean;
  taskId: string | null;
  projectId: string | null;
  clientId: string | null;
  ticketId: string | null;
  description: string | null;
  ticketType: string | null;
  area: string | null;
  timeEntry: {
    id: string;
    entryDate: Date;
    userId: string;
    user: { id: string; email: string; name: string | null };
  };
  task: {
    id: string;
    name: string;
    projectId: string;
    billable: boolean;
  } | null;
  project: {
    id: string;
    name: string;
    code: string | null;
    clientId: string;
  } | null;
  client: { id: string; name: string; code: string | null } | null;
};

const CR_CLOSED_STATUSES = new Set(['closed', 'resolved', 'legacy_ticket']);
const CR_APPROVAL_STATUSES = [
  'pending',
  'approved',
  'hold',
  'rejected',
  'in_delivery',
] as const;

/** FIX 6 — dimensions filled from task → project → client when denormalised ids are null. */
type NormalizedLine = LineForReport & {
  resolvedTaskId: string | null;
  resolvedProjectId: string | null;
  resolvedClientId: string | null;
};

const lineInclude = {
  timeEntry: {
    select: {
      id: true,
      entryDate: true,
      userId: true,
      user: { select: { id: true, email: true, name: true } },
    },
  },
  task: {
    select: { id: true, name: true, projectId: true, billable: true },
  },
  project: {
    select: { id: true, name: true, code: true, clientId: true },
  },
  client: { select: { id: true, name: true, code: true } },
} as const;

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rates: RatesService,
    private readonly visibility: VisibilityService,
    private readonly departments: DepartmentsService,
  ) {}

  async summary(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    query: ReportSummaryQueryDto,
  ) {
    this.assertDateRange(query.dateFrom, query.dateTo);
    const groupBy = query.groupBy ?? 'project';
    const commercial = await this.resolveCommercial(
      organisationId,
      membership,
    );

    // FINAL FIX 7 — revenue / billable rollups use approved time only
    const clientIds = resolveIds(query.clientId, query.clientIds);
    const projectIds = resolveIds(query.projectId, query.projectIds);
    const departmentIds = resolveIds(query.departmentId, query.departmentIds);
    const personIds = resolveIds(query.userId, query.userIds);
    const userIds = await this.scopedUserIds(
      organisationId,
      departmentIds,
      personIds,
    );
    const lines = await this.fetchLines(organisationId, membership, userId, {
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      clientIds,
      projectIds,
      userIds,
      taskId: query.taskId,
      entryStatus: 'approved',
    });

    const pending = await this.sumPendingMinutes(
      organisationId,
      membership,
      userId,
      {
        dateFrom: query.dateFrom,
        dateTo: query.dateTo,
        clientIds,
        projectIds,
        userIds,
        taskId: query.taskId,
      },
    );

    const managerByUserId =
      groupBy === 'manager'
        ? await this.managerLabelsByUserId(organisationId)
        : null;

    const departmentsByUserId =
      groupBy === 'department'
        ? await this.departmentsByUserId(
            organisationId,
            [...new Set(lines.map((l) => l.timeEntry.userId))],
          )
        : null;

    type Acc = {
      key: string;
      label: string;
      clientId: string | null;
      projectId: string | null;
      taskId: string | null;
      userId: string | null;
      departmentId: string | null;
      durationMinutes: number;
      billableMinutes: number;
      nonBillableMinutes: number;
      revenue: Prisma.Decimal;
      cost: Prisma.Decimal;
      currency: string | null;
    };

    const groups = new Map<string, Acc>();
    let totalDuration = 0;
    let totalBillable = 0;
    let totalNonBillable = 0;
    let unratedBillableMinutes = 0;
    let uncostedMinutes = 0;
    let totalRevenue = new Prisma.Decimal(0);
    let totalCost = new Prisma.Decimal(0);
    let currency: string | null = null;

    const emptyIds = {
      clientId: null as string | null,
      projectId: null as string | null,
      taskId: null as string | null,
      userId: null as string | null,
      departmentId: null as string | null,
    };

    for (const raw of lines) {
      const line = this.normalizeLine(raw);
      totalDuration += line.durationMinutes;
      if (line.billable) {
        totalBillable += line.durationMinutes;
      } else {
        totalNonBillable += line.durationMinutes;
      }

      const targets: Array<{
        key: string;
        label: string;
        clientId: string | null;
        projectId: string | null;
        taskId: string | null;
        userId: string | null;
        departmentId: string | null;
      }> =
        groupBy === 'department' && departmentsByUserId
          ? this.departmentGroupTargets(
              line.timeEntry.userId,
              departmentsByUserId,
            )
          : [
              {
                ...emptyIds,
                ...this.groupKey(groupBy, line, managerByUserId),
              },
            ];

      let lineRevenue: {
        amount: Prisma.Decimal;
        currency: string | null;
      } | null = null;
      let lineCost: {
        amount: Prisma.Decimal;
        currency: string | null;
      } | null = null;
      if (commercial) {
        if (line.billable) {
          lineRevenue = await this.lineRevenue(organisationId, line);
          if (lineRevenue) {
            totalRevenue = totalRevenue.add(lineRevenue.amount);
            currency = currency ?? lineRevenue.currency;
          } else {
            unratedBillableMinutes += line.durationMinutes;
          }
        }
        lineCost = await this.lineCost(organisationId, line);
        if (lineCost) {
          totalCost = totalCost.add(lineCost.amount);
          currency = currency ?? lineCost.currency;
        } else {
          uncostedMinutes += line.durationMinutes;
        }
      }

      for (const target of targets) {
        let acc = groups.get(target.key);
        if (!acc) {
          acc = {
            key: target.key,
            label: target.label,
            clientId: target.clientId,
            projectId: target.projectId,
            taskId: target.taskId,
            userId: target.userId,
            departmentId: target.departmentId,
            durationMinutes: 0,
            billableMinutes: 0,
            nonBillableMinutes: 0,
            revenue: new Prisma.Decimal(0),
            cost: new Prisma.Decimal(0),
            currency: null,
          };
          groups.set(target.key, acc);
        }

        acc.durationMinutes += line.durationMinutes;
        if (line.billable) {
          acc.billableMinutes += line.durationMinutes;
          if (lineRevenue) {
            acc.revenue = acc.revenue.add(lineRevenue.amount);
            acc.currency = acc.currency ?? lineRevenue.currency;
          }
        } else {
          acc.nonBillableMinutes += line.durationMinutes;
        }

        if (lineCost) {
          acc.cost = acc.cost.add(lineCost.amount);
          acc.currency = acc.currency ?? lineCost.currency;
        }
      }
    }

    const marginMoney = (revenue: Prisma.Decimal, cost: Prisma.Decimal) => {
      const margin = revenue.sub(cost);
      const marginPercent =
        revenue.gt(0)
          ? margin.mul(100).div(revenue).toFixed(2)
          : null;
      return {
        cost: cost.toFixed(2),
        margin: margin.toFixed(2),
        marginPercent,
      };
    };

    const mappedGroups = [...groups.values()]
      .sort((a, b) => b.durationMinutes - a.durationMinutes)
      .map((g) => {
        const money = commercial
          ? marginMoney(g.revenue, g.cost)
          : {
              cost: null as string | null,
              margin: null as string | null,
              marginPercent: null as string | null,
            };
        return {
          key: g.key,
          label: g.label,
          clientId: g.clientId,
          projectId: g.projectId,
          taskId: g.taskId,
          userId: g.userId,
          departmentId: g.departmentId,
          durationMinutes: g.durationMinutes,
          billableMinutes: g.billableMinutes,
          nonBillableMinutes: g.nonBillableMinutes,
          billableHours: this.minutesToHours(g.billableMinutes),
          nonBillableHours: this.minutesToHours(g.nonBillableMinutes),
          revenue: commercial ? g.revenue.toFixed(2) : null,
          cost: money.cost,
          margin: money.margin,
          marginPercent: money.marginPercent,
          currency: commercial ? g.currency : null,
        };
      });

    // Groups sum must equal totals (same loop) — except department fan-out
    const groupsRevenue = commercial
      ? mappedGroups.reduce(
          (sum, g) => sum.add(new Prisma.Decimal(g.revenue ?? '0')),
          new Prisma.Decimal(0),
        )
      : new Prisma.Decimal(0);
    const groupsCost = commercial
      ? mappedGroups.reduce(
          (sum, g) => sum.add(new Prisma.Decimal(g.cost ?? '0')),
          new Prisma.Decimal(0),
        )
      : new Prisma.Decimal(0);
    const departmentFanOut = groupBy === 'department';

    const totalsMoney = commercial
      ? marginMoney(totalRevenue, totalCost)
      : {
          cost: null as string | null,
          margin: null as string | null,
          marginPercent: null as string | null,
        };

    return {
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      groupBy,
      commercial,
      totals: {
        durationMinutes: totalDuration,
        billableMinutes: totalBillable,
        nonBillableMinutes: totalNonBillable,
        billableHours: this.minutesToHours(totalBillable),
        nonBillableHours: this.minutesToHours(totalNonBillable),
        revenue: commercial ? totalRevenue.toFixed(2) : null,
        cost: totalsMoney.cost,
        margin: totalsMoney.margin,
        marginPercent: totalsMoney.marginPercent,
        currency: commercial ? currency : null,
        unratedBillableMinutes: commercial ? unratedBillableMinutes : 0,
        unratedBillableHours: commercial
          ? this.minutesToHours(unratedBillableMinutes)
          : 0,
        uncostedMinutes: commercial ? uncostedMinutes : 0,
        uncostedHours: commercial
          ? this.minutesToHours(uncostedMinutes)
          : 0,
        pendingDurationMinutes: pending.durationMinutes,
        pendingBillableMinutes: pending.billableMinutes,
        pendingDurationHours: this.minutesToHours(pending.durationMinutes),
        pendingBillableHours: this.minutesToHours(pending.billableMinutes),
      },
      groups: mappedGroups,
      reconcile: commercial
        ? {
            groupsRevenue: groupsRevenue.toFixed(2),
            groupsCost: groupsCost.toFixed(2),
            matchesTotals: departmentFanOut
              ? true
              : this.moneyMatches(groupsRevenue, totalRevenue) &&
                this.moneyMatches(groupsCost, totalCost),
            lineCount: lines.length,
          }
        : {
            groupsRevenue: '0.00',
            groupsCost: '0.00',
            matchesTotals: true,
            lineCount: lines.length,
          },
      revenuePolicy: 'approved_only' as const,
    };
  }

  async detailed(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    query: ReportDetailedQueryDto,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    this.assertDateRange(query.dateFrom, query.dateTo);
    const { page, pageSize, skip, take } = resolvePagination(query);
    const commercial = await this.resolveCommercial(
      organisationId,
      membership,
    );

    const clientIds = resolveIds(query.clientId, query.clientIds);
    const projectIds = resolveIds(query.projectId, query.projectIds);
    const departmentIds = resolveIds(query.departmentId, query.departmentIds);
    const personIds = resolveIds(query.userId, query.userIds);
    const userIds = await this.scopedUserIds(
      organisationId,
      departmentIds,
      personIds,
    );
    const where = await this.lineWhere(
      organisationId,
      membership,
      userId,
      {
        dateFrom: query.dateFrom,
        dateTo: query.dateTo,
        clientIds,
        projectIds,
        userIds,
        taskId: query.taskId,
        billable: query.billable,
      },
    );

    try {
      const [rows, total] = await this.prisma.$transaction([
        this.prisma.timeLine.findMany({
          where,
          include: lineInclude,
          orderBy: [
            { timeEntry: { entryDate: 'desc' } },
            { createdAt: 'desc' },
          ],
          skip,
          take,
        }),
        this.prisma.timeLine.count({ where }),
      ]);

      const data: Record<string, unknown>[] = [];
      for (const raw of rows as LineForReport[]) {
        const line = this.normalizeLine(raw);
        const revenue =
          commercial && line.billable
            ? await this.lineRevenue(organisationId, line)
            : null;
        data.push({
          id: line.id,
          entryId: line.timeEntry.id,
          entryDate: line.timeEntry.entryDate,
          userId: line.timeEntry.userId,
          userEmail: line.timeEntry.user.email,
          userName: line.timeEntry.user.name,
          taskId: line.resolvedTaskId,
          taskName: line.task?.name ?? null,
          projectId: line.resolvedProjectId,
          projectName: line.project?.name ?? null,
          clientId: line.resolvedClientId,
          clientName: line.client?.name ?? null,
          durationMinutes: line.durationMinutes,
          hours: this.minutesToHours(line.durationMinutes),
          billable: line.billable,
          ticketType: line.ticketType,
          area: line.area,
          description: line.description,
          billableRate: commercial ? (revenue?.rate ?? null) : null,
          rateScope: commercial ? (revenue?.scope ?? null) : null,
          revenue: commercial && revenue ? revenue.amount.toFixed(2) : null,
          currency: commercial ? (revenue?.currency ?? null) : null,
          unrated: commercial ? line.billable && !revenue : false,
          commercial,
        });
      }

      return buildPaginatedResult(data, total, page, pageSize);
    } catch (error) {
      mapPrismaError(error);
    }
  }

  /**
   * Phase2 FIX3 — budget vs estimate vs actual (+ early-finish under estimate).
   * Commercial roles also get project value, recognised revenue, cost, remaining £, forecast margin.
   */
  async budget(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    query: ReportBudgetQueryDto,
  ) {
    this.assertDateRange(query.dateFrom, query.dateTo);
    const entryStatus = query.entryStatus ?? 'approved';
    const commercial = await this.resolveCommercial(
      organisationId,
      membership,
    );

    const projectVis = await this.visibility.projectWhere(
      organisationId,
      membership,
    );

    const filterProjectIds = resolveIds(query.projectId, query.projectIds);
    const departmentIds = resolveIds(query.departmentId, query.departmentIds);

    const projects = await this.prisma.project.findMany({
      where: {
        organisationId,
        ...projectVis,
        status: { not: 'archived' },
        ...(filterProjectIds ? { id: { in: filterProjectIds } } : {}),
      },
      select: {
        id: true,
        name: true,
        code: true,
        budgetHours: true,
        budgetValue: true,
        status: true,
        startDate: true,
        endDate: true,
        tasks: {
          where: { status: { in: ['open', 'done'] } },
          select: {
            id: true,
            name: true,
            status: true,
            estimatedHours: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    const projectIds = projects.map((p) => p.id);
    const actualByProject = new Map<string, number>();
    const actualByTask = new Map<string, number>();
    const departmentUserIds = await this.scopedUserIds(
      organisationId,
      departmentIds,
    );

    if (projectIds.length > 0) {
      let statusFilter: Prisma.StringFilter | string | undefined;
      if (entryStatus === 'approved') {
        statusFilter = 'approved';
      } else if (entryStatus === 'pending') {
        statusFilter = { not: 'approved' };
      } else {
        statusFilter = undefined;
      }

      const lines = await this.prisma.timeLine.findMany({
        where: {
          organisationId,
          projectId: { in: projectIds },
          timeEntry: {
            organisationId,
            entryDate: {
              gte: new Date(query.dateFrom),
              lte: new Date(query.dateTo),
            },
            ...(departmentUserIds
              ? { userId: { in: departmentUserIds } }
              : {}),
            ...(statusFilter !== undefined ? { status: statusFilter } : {}),
          },
        },
        select: {
          projectId: true,
          taskId: true,
          durationMinutes: true,
        },
      });

      for (const line of lines) {
        if (line.projectId) {
          actualByProject.set(
            line.projectId,
            (actualByProject.get(line.projectId) ?? 0) + line.durationMinutes,
          );
        }
        if (line.taskId) {
          actualByTask.set(
            line.taskId,
            (actualByTask.get(line.taskId) ?? 0) + line.durationMinutes,
          );
        }
      }
    }

    const revenueByProject = new Map<string, Prisma.Decimal>();
    const costByProject = new Map<string, Prisma.Decimal>();
    let moneyCurrency: string | null = null;

    if (commercial && projectIds.length > 0) {
      const moneyLines = await this.fetchLines(
        organisationId,
        membership,
        userId,
        {
          dateFrom: query.dateFrom,
          dateTo: query.dateTo,
          projectIds,
          userIds: departmentUserIds,
          entryStatus,
        },
      );
      for (const raw of moneyLines) {
        const line = this.normalizeLine(raw);
        const pid = line.resolvedProjectId;
        if (!pid || !projectIds.includes(pid)) continue;

        if (line.billable) {
          const rev = await this.lineRevenue(organisationId, line);
          if (rev) {
            revenueByProject.set(
              pid,
              (revenueByProject.get(pid) ?? new Prisma.Decimal(0)).add(
                rev.amount,
              ),
            );
            moneyCurrency = moneyCurrency ?? rev.currency;
          }
        }
        const cost = await this.lineCost(organisationId, line);
        if (cost) {
          costByProject.set(
            pid,
            (costByProject.get(pid) ?? new Prisma.Decimal(0)).add(cost.amount),
          );
          moneyCurrency = moneyCurrency ?? cost.currency;
        }
      }
    }

    if (commercial && !moneyCurrency) {
      const org = await this.prisma.organisation.findUnique({
        where: { id: organisationId },
        select: { currency: true },
      });
      moneyCurrency = org?.currency ?? 'GBP';
    }

    const moneyOrNull = (n: Prisma.Decimal | number | null) =>
      commercial && n != null ? Number(n).toFixed(2) : null;

    const projectRows = projects.map((project) => {
      const budgetHours =
        project.budgetHours != null ? Number(project.budgetHours) : null;
      const budgetValue =
        commercial && project.budgetValue != null
          ? Number(project.budgetValue)
          : null;
      const estimatedHours = project.tasks.reduce(
        (sum, t) =>
          sum + (t.estimatedHours != null ? Number(t.estimatedHours) : 0),
        0,
      );
      const actualMinutes = actualByProject.get(project.id) ?? 0;
      const actualHours = actualMinutes / 60;
      const overBudgetEstimate =
        budgetHours != null && estimatedHours > budgetHours + 1e-9;
      const overBudgetActual =
        budgetHours != null && actualHours > budgetHours + 1e-9;

      const recognised =
        commercial && revenueByProject.has(project.id)
          ? Number(revenueByProject.get(project.id)!)
          : commercial
            ? 0
            : null;
      const resourceCost =
        commercial && costByProject.has(project.id)
          ? Number(costByProject.get(project.id)!)
          : commercial
            ? 0
            : null;
      const remainingBudgetValue =
        budgetValue != null && recognised != null
          ? budgetValue - recognised
          : null;
      const forecastMargin =
        budgetValue != null && resourceCost != null
          ? budgetValue - resourceCost
          : recognised != null && resourceCost != null
            ? recognised - resourceCost
            : null;

      const tasks = project.tasks.map((task) => {
        const estimate =
          task.estimatedHours != null ? Number(task.estimatedHours) : null;
        const taskActualMinutes = actualByTask.get(task.id) ?? 0;
        const taskActualHours = taskActualMinutes / 60;
        const underEstimate =
          task.status === 'done' &&
          estimate != null &&
          estimate > 0 &&
          taskActualHours < estimate - 1e-9;

        return {
          taskId: task.id,
          taskName: task.name,
          status: task.status,
          estimatedHours: estimate,
          actualHours: Number(taskActualHours.toFixed(2)),
          actualMinutes: taskActualMinutes,
          underEstimate,
          varianceHours:
            estimate != null
              ? Number((taskActualHours - estimate).toFixed(2))
              : null,
        };
      });

      return {
        projectId: project.id,
        projectName: project.name,
        projectCode: project.code,
        status: project.status,
        budgetHours,
        estimatedHours: Number(estimatedHours.toFixed(2)),
        actualHours: Number(actualHours.toFixed(2)),
        actualMinutes,
        remainingBudgetHours:
          budgetHours != null
            ? Number((budgetHours - actualHours).toFixed(2))
            : null,
        overBudgetEstimate,
        overBudgetActual,
        startDate: project.startDate
          ? project.startDate.toISOString().slice(0, 10)
          : null,
        endDate: project.endDate
          ? project.endDate.toISOString().slice(0, 10)
          : null,
        ...this.budgetBurnSignal({
          budgetHours,
          actualHours,
          startDate: project.startDate,
          endDate: project.endDate,
          asOf: new Date(query.dateTo),
        }),
        budgetValue: moneyOrNull(budgetValue),
        recognisedRevenue: moneyOrNull(recognised),
        resourceCost: moneyOrNull(resourceCost),
        remainingBudgetValue: moneyOrNull(remainingBudgetValue),
        forecastMargin: moneyOrNull(forecastMargin),
        currency: commercial ? moneyCurrency : null,
        tasks,
      };
    });

    return {
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      entryStatus,
      commercial,
      projects: projectRows,
    };
  }

  /**
   * Utilisation: approved tracked ÷ (planned − leaveDays×8) for active members.
   * Planned hours come from utilisation_months; missing → empty state.
   */
  async utilisation(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    query: ReportUtilisationQueryDto,
  ) {
    const yearMonth = query.yearMonth;
    if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
      throw new BadRequestException('yearMonth must be YYYY-MM');
    }
    const monthNum = Number(yearMonth.slice(5, 7));
    if (monthNum < 1 || monthNum > 12) {
      throw new BadRequestException('yearMonth month must be 01–12');
    }

    const capacity = await this.prisma.utilisationMonth.findUnique({
      where: {
        organisationId_yearMonth: { organisationId, yearMonth },
      },
    });
    if (!capacity) {
      return {
        yearMonth,
        plannedHours: null as number | null,
        missingCapacity: true as const,
        people: [] as Array<{
          userId: string;
          userName: string | null;
          userEmail: string;
          plannedHours: number;
          leaveDays: number;
          leaveHours: number;
          availableHours: number;
          trackedHours: string;
          utilisationPct: number | null;
        }>,
      };
    }

    const plannedHours = Number(capacity.plannedHours);
    const year = Number(yearMonth.slice(0, 4));
    const lastDay = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
    const dateFrom = `${yearMonth}-01`;
    const dateTo = `${yearMonth}-${String(lastDay).padStart(2, '0')}`;

    const reportScope = scopeFor(membership.permissions, 'report', 'view');
    let membershipFilter: Prisma.MembershipWhereInput = {
      organisationId,
      status: 'active',
    };
    if (!reportScope) {
      membershipFilter = { ...membershipFilter, id: { in: [] } };
    } else if (reportScope === 'own') {
      membershipFilter = { ...membershipFilter, userId };
    } else if (reportScope === 'managed') {
      const ids = await this.visibility.managedMembershipIds(
        organisationId,
        membership.id,
      );
      membershipFilter = { ...membershipFilter, id: { in: ids } };
    }

    if (query.managerId) {
      membershipFilter = { ...membershipFilter, managerId: query.managerId };
    }

    if (query.departmentId) {
      const departmentUserIds = await this.departments.userIdsInDepartment(
        organisationId,
        query.departmentId,
      );
      if (query.userId) {
        membershipFilter = {
          ...membershipFilter,
          userId: departmentUserIds.includes(query.userId)
            ? query.userId
            : { in: [] },
        };
      } else {
        membershipFilter = {
          ...membershipFilter,
          userId: { in: departmentUserIds },
        };
      }
    } else if (query.userId) {
      membershipFilter = { ...membershipFilter, userId: query.userId };
    }

    const memberships = await this.prisma.membership.findMany({
      where: membershipFilter,
      select: {
        userId: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });

    const peopleByUser = new Map<
      string,
      { userId: string; userName: string | null; userEmail: string }
    >();
    for (const m of memberships) {
      if (!peopleByUser.has(m.userId)) {
        peopleByUser.set(m.userId, {
          userId: m.userId,
          userName: m.user.name,
          userEmail: m.user.email,
        });
      }
    }
    const userIds = [...peopleByUser.keys()];

    const trackedByUser = new Map<string, number>();
    if (userIds.length > 0) {
      const lines = await this.prisma.timeLine.findMany({
        where: {
          organisationId,
          ...(query.clientId ? { clientId: query.clientId } : {}),
          ...(query.projectId ? { projectId: query.projectId } : {}),
          timeEntry: {
            organisationId,
            status: 'approved',
            userId: { in: userIds },
            entryDate: {
              gte: new Date(`${dateFrom}T00:00:00.000Z`),
              lte: new Date(`${dateTo}T23:59:59.999Z`),
            },
          },
        },
        select: {
          durationMinutes: true,
          timeEntry: { select: { userId: true } },
        },
      });
      for (const line of lines) {
        const uid = line.timeEntry.userId;
        trackedByUser.set(
          uid,
          (trackedByUser.get(uid) ?? 0) + line.durationMinutes,
        );
      }
    }

    const leaveRows =
      userIds.length === 0
        ? []
        : await this.prisma.leaveEntry.findMany({
            where: {
              organisationId,
              yearMonth,
              userId: { in: userIds },
            },
            select: { userId: true, leaveDays: true },
          });
    const leaveByUser = new Map(
      leaveRows.map((r) => [r.userId, Number(r.leaveDays)]),
    );

    const people = [...peopleByUser.values()]
      .map((p) => {
        const leaveDays = leaveByUser.get(p.userId) ?? 0;
        const trackedMinutes = trackedByUser.get(p.userId) ?? 0;
        const trackedHoursNum = trackedMinutes / 60;
        const trackedHours = this.minutesToHours(trackedMinutes);
        const { leaveHours, availableHours, utilisationPct } =
          utilisationFromHours(plannedHours, leaveDays, trackedHoursNum);
        return {
          userId: p.userId,
          userName: p.userName,
          userEmail: p.userEmail,
          plannedHours,
          leaveDays,
          leaveHours,
          availableHours,
          trackedHours,
          utilisationPct,
        };
      })
      .sort((a, b) => {
        if (a.utilisationPct == null && b.utilisationPct == null) return 0;
        if (a.utilisationPct == null) return 1;
        if (b.utilisationPct == null) return -1;
        return b.utilisationPct - a.utilisationPct;
      });

    return {
      yearMonth,
      plannedHours,
      missingCapacity: false as const,
      people,
    };
  }

  /**
   * Change Request dashboard: hybrid dates + value KPIs + CR-linked profit.
   * Money fields only when rate:view (commercial).
   */
  async crReport(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    query: ReportCrQueryDto,
  ) {
    this.assertDateRange(query.dateFrom, query.dateTo);
    const commercial = await this.resolveCommercial(
      organisationId,
      membership,
    );
    const rangeStart = new Date(`${query.dateFrom}T00:00:00.000Z`);
    const rangeEnd = new Date(`${query.dateTo}T23:59:59.999Z`);
    const orgTz = await this.prisma.organisation.findUnique({
      where: { id: organisationId },
      select: { timezone: true },
    });
    const asOf = new Date();
    const timeZone = orgTz?.timezone?.trim() || 'UTC';

    const ticketVis = await this.visibility.ticketWhere(
      organisationId,
      membership,
    );
    const clientIds = resolveIds(query.clientId, query.clientIds);
    const projectIds = resolveIds(query.projectId, query.projectIds);
    const departmentIds = resolveIds(query.departmentId, query.departmentIds);
    const personIds = resolveIds(query.userId, query.userIds);

    const tickets = await this.prisma.ticket.findMany({
      where: {
        organisationId,
        ticketType: 'change_request',
        ...ticketVis,
        ...(clientIds ? { clientId: { in: clientIds } } : {}),
        ...(projectIds ? { projectId: { in: projectIds } } : {}),
        ...(departmentIds ? { departmentId: { in: departmentIds } } : {}),
      },
      select: {
        id: true,
        reference: true,
        title: true,
        description: true,
        status: true,
        crApprovalStatus: true,
        crValue: true,
        crValueCurrency: true,
        openedAt: true,
        dueAt: true,
        resolvedAt: true,
        closedAt: true,
        createdAt: true,
        clientId: true,
        projectId: true,
        departmentId: true,
        client: { select: { name: true, currency: true } },
        project: { select: { name: true } },
        department: { select: { name: true } },
      },
    });

    const openedInRange = tickets.filter((t) => {
      const opened = t.openedAt ?? t.createdAt;
      return opened >= rangeStart && opened <= rangeEnd;
    });
    const stillOpen = tickets.filter(
      (t) => !CR_CLOSED_STATUSES.has(t.status),
    );

    const moneyOrNull = (n: number) =>
      commercial ? n.toFixed(2) : null;

    const sumValueByStatus = (rows: typeof tickets, status: string) => {
      let sum = 0;
      let count = 0;
      for (const t of rows) {
        const st = t.crApprovalStatus ?? 'pending';
        if (st !== status) continue;
        count += 1;
        if (t.crValue != null) sum += Number(t.crValue);
      }
      return { sum, count };
    };

    const pendingAgg = sumValueByStatus(openedInRange, 'pending');
    const approvedAgg = sumValueByStatus(openedInRange, 'approved');
    const holdAgg = sumValueByStatus(openedInRange, 'hold');
    const inDeliveryAgg = sumValueByStatus(openedInRange, 'in_delivery');
    const rejectedAgg = sumValueByStatus(openedInRange, 'rejected');

    let totalValueNum = 0;
    for (const t of openedInRange) {
      if (t.crValue != null) totalValueNum += Number(t.crValue);
    }

    const byApproval = CR_APPROVAL_STATUSES.map((status) => {
      const agg = sumValueByStatus(openedInRange, status);
      return {
        status,
        count: agg.count,
        value: moneyOrNull(agg.sum),
      };
    });

    const agingBuckets: Record<
      '0_30' | '31_60' | '61_90' | '90_plus',
      {
        count: number;
        value: number;
        candidates: Array<{
          reference: string;
          value: number;
          openedAt: Date;
        }>;
      }
    > = {
      '0_30': { count: 0, value: 0, candidates: [] },
      '31_60': { count: 0, value: 0, candidates: [] },
      '61_90': { count: 0, value: 0, candidates: [] },
      '90_plus': { count: 0, value: 0, candidates: [] },
    };
    for (const t of stillOpen) {
      const opened = t.openedAt ?? t.createdAt;
      const ageDays = this.calendarAgeDays(opened, asOf, timeZone);
      const bucket =
        ageDays <= 30
          ? '0_30'
          : ageDays <= 60
            ? '31_60'
            : ageDays <= 90
              ? '61_90'
              : '90_plus';
      agingBuckets[bucket].count += 1;
      const ticketValue = t.crValue != null ? Number(t.crValue) : 0;
      if (t.crValue != null) agingBuckets[bucket].value += ticketValue;
      agingBuckets[bucket].candidates.push({
        reference: t.reference,
        value: ticketValue,
        openedAt: opened,
      });
    }
    const aging = (
      ['0_30', '31_60', '61_90', '90_plus'] as const
    ).map((bucket) => {
      const bucketData = agingBuckets[bucket];
      const topRefs = [...bucketData.candidates]
        .sort((a, b) => {
          if (commercial) {
            if (b.value !== a.value) return b.value - a.value;
          }
          return a.openedAt.getTime() - b.openedAt.getTime();
        })
        .slice(0, 3)
        .map((c) => c.reference);
      return {
        bucket,
        count: bucketData.count,
        value: moneyOrNull(bucketData.value),
        topRefs,
      };
    });

    // Person filter scopes time only; department already applied on tickets for KPIs.
    const timeUserIds = await this.scopedUserIds(
      organisationId,
      departmentIds,
      personIds,
    );
    const lines = await this.fetchLines(organisationId, membership, userId, {
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      clientIds,
      projectIds,
      userIds: timeUserIds,
      ticketType: 'change_request',
      entryStatus: 'approved',
    });

    const ticketById = new Map(tickets.map((t) => [t.id, t]));
    const minutesByTicket = new Map<string, number>();
    const costByTicket = new Map<string, number>();
    const personAcc = new Map<
      string,
      {
        userId: string;
        label: string;
        approvedMinutes: number;
        revenue: number;
        cost: number;
      }
    >();

    for (const raw of lines) {
      const line = this.normalizeLine(raw);
      const tid = line.ticketId;
      if (!tid || !ticketById.has(tid)) continue;

      minutesByTicket.set(
        tid,
        (minutesByTicket.get(tid) ?? 0) + line.durationMinutes,
      );

      let revenueAmt = 0;
      let costAmt = 0;
      if (commercial) {
        if (line.billable) {
          const rev = await this.lineRevenue(organisationId, line);
          if (rev) revenueAmt = Number(rev.amount);
        }
        const cost = await this.lineCost(organisationId, line);
        if (cost) {
          costAmt = Number(cost.amount);
          costByTicket.set(
            tid,
            (costByTicket.get(tid) ?? 0) + costAmt,
          );
        }
      }

      const uid = line.timeEntry.userId;
      let person = personAcc.get(uid);
      if (!person) {
        person = {
          userId: uid,
          label:
            line.timeEntry.user.name ??
            line.timeEntry.user.email ??
            uid,
          approvedMinutes: 0,
          revenue: 0,
          cost: 0,
        };
        personAcc.set(uid, person);
      }
      person.approvedMinutes += line.durationMinutes;
      person.revenue += revenueAmt;
      person.cost += costAmt;
    }

    const departmentsByUserId = await this.departmentsByUserId(
      organisationId,
      [...personAcc.keys()],
    );
    const deptAcc = new Map<
      string,
      {
        departmentId: string | null;
        label: string;
        approvedMinutes: number;
        revenue: number;
        cost: number;
      }
    >();
    for (const person of personAcc.values()) {
      const targets = this.departmentGroupTargets(
        person.userId,
        departmentsByUserId,
      );
      for (const target of targets) {
        let dept = deptAcc.get(target.key);
        if (!dept) {
          dept = {
            departmentId: target.departmentId,
            label: target.label,
            approvedMinutes: 0,
            revenue: 0,
            cost: 0,
          };
          deptAcc.set(target.key, dept);
        }
        dept.approvedMinutes += person.approvedMinutes;
        dept.revenue += person.revenue;
        dept.cost += person.cost;
      }
    }

    const ticketIdsForTable = new Set<string>();
    for (const t of openedInRange) ticketIdsForTable.add(t.id);
    for (const tid of minutesByTicket.keys()) ticketIdsForTable.add(tid);

    const ticketRows = [...ticketIdsForTable]
      .map((id) => ticketById.get(id))
      .filter((t): t is NonNullable<typeof t> => Boolean(t))
      .map((t) => {
        const opened = t.openedAt ?? t.createdAt;
        const ageDays = this.calendarAgeDays(opened, asOf, timeZone);
        const approvedMinutes = minutesByTicket.get(t.id) ?? 0;
        const cost =
          commercial && costByTicket.has(t.id)
            ? costByTicket.get(t.id)!
            : null;
        const crValue =
          commercial && t.crValue != null ? Number(t.crValue) : null;
        const marginVsValue =
          commercial && crValue != null && cost != null
            ? crValue - cost
            : null;
        return {
          id: t.id,
          reference: t.reference,
          title: t.title,
          clientName: t.client?.name ?? '—',
          projectName: t.project?.name ?? '—',
          departmentName: t.department?.name ?? null,
          crApprovalStatus: t.crApprovalStatus ?? 'pending',
          ticketStatus: t.status,
          openedAt: opened.toISOString(),
          dueAt: t.dueAt ? t.dueAt.toISOString() : null,
          resolvedAt: t.resolvedAt ? t.resolvedAt.toISOString() : null,
          closedAt: t.closedAt ? t.closedAt.toISOString() : null,
          ageDays,
          crValue:
            commercial && t.crValue != null
              ? Number(t.crValue).toFixed(2)
              : null,
          crValueCurrency: commercial ? t.crValueCurrency : null,
          approvedMinutes,
          cost: cost != null ? cost.toFixed(2) : null,
          marginVsValue:
            marginVsValue != null ? marginVsValue.toFixed(2) : null,
        };
      })
      .sort((a, b) => a.reference.localeCompare(b.reference));

    const byPerson = [...personAcc.values()]
      .map((p) => ({
        userId: p.userId,
        label: p.label,
        approvedMinutes: p.approvedMinutes,
        revenue: commercial ? p.revenue.toFixed(2) : null,
        cost: commercial ? p.cost.toFixed(2) : null,
        margin: commercial
          ? (p.revenue - p.cost).toFixed(2)
          : null,
      }))
      .sort((a, b) => b.approvedMinutes - a.approvedMinutes);

    const byDepartment = [...deptAcc.values()]
      .map((d) => ({
        departmentId: d.departmentId,
        label: d.label,
        approvedMinutes: d.approvedMinutes,
        revenue: commercial ? d.revenue.toFixed(2) : null,
        cost: commercial ? d.cost.toFixed(2) : null,
        margin: commercial
          ? (d.revenue - d.cost).toFixed(2)
          : null,
      }))
      .sort((a, b) => b.approvedMinutes - a.approvedMinutes);

    const currencies = new Set<string>();
    if (commercial) {
      for (const t of openedInRange) {
        const c = t.crValueCurrency?.trim() || t.client?.currency?.trim();
        if (c) currencies.add(c);
      }
    }

    return {
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      commercial,
      currency: currencies.size === 1 ? [...currencies][0]! : null,
      mixedCurrencies: commercial && currencies.size > 1,
      kpis: {
        totalValue: moneyOrNull(totalValueNum),
        pendingValue: moneyOrNull(pendingAgg.sum),
        holdValue: moneyOrNull(holdAgg.sum),
        inDeliveryValue: moneyOrNull(inDeliveryAgg.sum),
        rejectedValue: moneyOrNull(rejectedAgg.sum),
        approvedValue: moneyOrNull(approvedAgg.sum),
        totalCount: openedInRange.length,
        pendingCount: pendingAgg.count,
        holdCount: holdAgg.count,
        inDeliveryCount: inDeliveryAgg.count,
        rejectedCount: rejectedAgg.count,
        approvedCount: approvedAgg.count,
        openedInRangeCount: openedInRange.length,
      },
      byApproval,
      aging,
      tickets: ticketRows,
      byPerson,
      byDepartment,
    };
  }

  /**
   * Expand panel for one Change Request row.
   * Hours/cost use the same approved-line filters as the CR report.
   */
  async crTicketDetail(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    ticketId: string,
    query: ReportCrQueryDto,
  ) {
    this.assertDateRange(query.dateFrom, query.dateTo);
    const commercial = await this.resolveCommercial(
      organisationId,
      membership,
    );
    const ticketVis = await this.visibility.ticketWhere(
      organisationId,
      membership,
    );
    const ticket = await this.prisma.ticket.findFirst({
      where: {
        id: ticketId,
        organisationId,
        ticketType: 'change_request',
        ...ticketVis,
      },
      select: {
        id: true,
        reference: true,
        title: true,
        description: true,
        status: true,
        crApprovalStatus: true,
        crValue: true,
        crValueCurrency: true,
        openedAt: true,
        dueAt: true,
        resolvedAt: true,
        closedAt: true,
        createdAt: true,
        client: { select: { name: true, currency: true } },
        project: { select: { name: true } },
        department: { select: { name: true } },
      },
    });
    if (!ticket) {
      throw new NotFoundException('Change Request not found');
    }

    const clientIds = resolveIds(query.clientId, query.clientIds);
    const projectIds = resolveIds(query.projectId, query.projectIds);
    const departmentIds = resolveIds(query.departmentId, query.departmentIds);
    const personIds = resolveIds(query.userId, query.userIds);
    const timeUserIds = await this.scopedUserIds(
      organisationId,
      departmentIds,
      personIds,
    );
    const lines = await this.fetchLines(organisationId, membership, userId, {
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      clientIds,
      projectIds,
      userIds: timeUserIds,
      ticketType: 'change_request',
      entryStatus: 'approved',
    });

    const ticketLines = lines.filter((raw) => {
      const line = this.normalizeLine(raw);
      return line.ticketId === ticket.id;
    });

    const personAcc = new Map<
      string,
      {
        userId: string;
        label: string;
        approvedMinutes: number;
        cost: number;
      }
    >();
    let totalMinutes = 0;
    let totalCost = 0;
    const recentCandidates: Array<{
      id: string;
      date: string;
      personName: string;
      description: string | null;
      minutes: number;
      entryDate: Date;
    }> = [];

    for (const raw of ticketLines) {
      const line = this.normalizeLine(raw);
      totalMinutes += line.durationMinutes;
      let costAmt = 0;
      if (commercial) {
        const cost = await this.lineCost(organisationId, line);
        if (cost) {
          costAmt = Number(cost.amount);
          totalCost += costAmt;
        }
      }
      const uid = line.timeEntry.userId;
      let person = personAcc.get(uid);
      if (!person) {
        person = {
          userId: uid,
          label:
            line.timeEntry.user.name ??
            line.timeEntry.user.email ??
            uid,
          approvedMinutes: 0,
          cost: 0,
        };
        personAcc.set(uid, person);
      }
      person.approvedMinutes += line.durationMinutes;
      person.cost += costAmt;
      recentCandidates.push({
        id: line.id,
        date: line.timeEntry.entryDate.toISOString().slice(0, 10),
        personName:
          line.timeEntry.user.name ??
          line.timeEntry.user.email ??
          uid,
        description: line.description,
        minutes: line.durationMinutes,
        entryDate: line.timeEntry.entryDate,
      });
    }

    recentCandidates.sort(
      (a, b) => b.entryDate.getTime() - a.entryDate.getTime(),
    );
    const recentLines = recentCandidates.slice(0, 10).map((r) => ({
      id: r.id,
      date: r.date,
      personName: r.personName,
      description: r.description,
      minutes: r.minutes,
    }));

    const crValue =
      commercial && ticket.crValue != null ? Number(ticket.crValue) : null;
    const cost = commercial ? totalCost : null;
    const marginVsValue =
      commercial && crValue != null && cost != null ? crValue - cost : null;
    const marginPct =
      commercial && crValue != null && crValue > 0 && marginVsValue != null
        ? (marginVsValue / crValue) * 100
        : null;
    const opened = ticket.openedAt ?? ticket.createdAt;

    return {
      id: ticket.id,
      reference: ticket.reference,
      title: ticket.title,
      description: ticket.description,
      clientName: ticket.client?.name ?? '—',
      projectName: ticket.project?.name ?? '—',
      departmentName: ticket.department?.name ?? null,
      crApprovalStatus: ticket.crApprovalStatus ?? 'pending',
      ticketStatus: ticket.status,
      openedAt: opened.toISOString(),
      dueAt: ticket.dueAt ? ticket.dueAt.toISOString() : null,
      resolvedAt: ticket.resolvedAt ? ticket.resolvedAt.toISOString() : null,
      closedAt: ticket.closedAt ? ticket.closedAt.toISOString() : null,
      commercial,
      currency:
        commercial
          ? ticket.crValueCurrency?.trim() ||
            ticket.client?.currency?.trim() ||
            null
          : null,
      crValue: crValue != null ? crValue.toFixed(2) : null,
      cost: cost != null ? cost.toFixed(2) : null,
      marginVsValue:
        marginVsValue != null ? marginVsValue.toFixed(2) : null,
      marginPct: marginPct != null ? marginPct.toFixed(1) : null,
      approvedMinutes: totalMinutes,
      byPerson: [...personAcc.values()]
        .map((p) => ({
          userId: p.userId,
          label: p.label,
          approvedMinutes: p.approvedMinutes,
          cost: commercial ? p.cost.toFixed(2) : null,
        }))
        .sort((a, b) => b.approvedMinutes - a.approvedMinutes),
      recentLines,
    };
  }

  /**
   * Phase2 FIX5 — waiting / approved / rejected approval pipeline (slices).
   */
  async approvalsReport(
    organisationId: string,
    membership: AuthMembership,
    _userId: string,
    query: ReportApprovalsQueryDto,
  ) {
    this.assertDateRange(query.dateFrom, query.dateTo);
    const statusFilter = query.status ?? 'all';

    const projectVis = await this.visibility.projectWhere(
      organisationId,
      membership,
    );
    const visibleProjects = await this.prisma.project.findMany({
      where: { organisationId, ...projectVis },
      select: { id: true },
    });
    const visibleProjectIds = new Set(visibleProjects.map((p) => p.id));
    const canSeeAllProjects = Object.keys(projectVis).length === 0;

    const filterProjectIds = resolveIds(query.projectId, query.projectIds);
    const departmentIds = resolveIds(query.departmentId, query.departmentIds);
    const personIds = resolveIds(query.userId, query.userIds);
    const approvalUserIds = await this.scopedUserIds(
      organisationId,
      departmentIds,
      personIds,
    );
    const slices = await this.prisma.timesheetPeriodSlice.findMany({
      where: {
        organisationId,
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(filterProjectIds ? { projectId: { in: filterProjectIds } } : {}),
        timesheetPeriod: {
          organisationId,
          ...(approvalUserIds ? { userId: { in: approvalUserIds } } : {}),
          OR: [
            {
              periodStart: {
                gte: new Date(query.dateFrom),
                lte: new Date(query.dateTo),
              },
            },
            {
              periodEnd: {
                gte: new Date(query.dateFrom),
                lte: new Date(query.dateTo),
              },
            },
            {
              AND: [
                { periodStart: { lte: new Date(query.dateFrom) } },
                { periodEnd: { gte: new Date(query.dateTo) } },
              ],
            },
          ],
        },
      },
      include: {
        project: {
          select: {
            id: true,
            name: true,
            code: true,
            ownerId: true,
            client: { select: { id: true, name: true } },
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
      orderBy: [{ createdAt: 'desc' }],
    });

    const visibleSlices = slices.filter((slice) => {
      if (
        !canSeeAllProjects &&
        slice.projectId &&
        !visibleProjectIds.has(slice.projectId)
      ) {
        return false;
      }
      if (!canSeeAllProjects && !slice.projectId) {
        return false;
      }
      return true;
    });

    const durationByKey = await sumSliceMinutes(
      this.prisma,
      organisationId,
      visibleSlices,
    );

    const sliceIds = visibleSlices.map((s) => s.id);
    const decisions =
      sliceIds.length === 0
        ? []
        : await this.prisma.approval.findMany({
            where: {
              organisationId,
              timesheetPeriodSliceId: { in: sliceIds },
            },
            orderBy: { decidedAt: 'desc' },
            select: {
              timesheetPeriodSliceId: true,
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
    const decisionBySlice = new Map<string, (typeof decisions)[number]>();
    for (const d of decisions) {
      if (!d.timesheetPeriodSliceId) continue;
      if (!decisionBySlice.has(d.timesheetPeriodSliceId)) {
        decisionBySlice.set(d.timesheetPeriodSliceId, d);
      }
    }

    const rows = [];
    for (const slice of visibleSlices) {
      const managerName = slice.project?.owner
        ? slice.project.owner.user.name || slice.project.owner.user.email
        : null;
      const period = slice.timesheetPeriod;
      const durationKey =
        period.periodStart && period.periodEnd
          ? sliceMinutesKey(
              period.userId,
              slice.projectId,
              period.periodStart,
              period.periodEnd,
            )
          : null;
      const decision = decisionBySlice.get(slice.id);
      const decidedByName = decision?.approver
        ? decision.approver.user.name ||
          decision.approver.user.email ||
          null
        : null;

      rows.push({
        sliceId: slice.id,
        periodId: slice.timesheetPeriodId,
        status: slice.status,
        projectId: slice.projectId,
        projectName: slice.project?.name ?? 'No project',
        projectCode: slice.project?.code ?? null,
        clientName: slice.project?.client?.name ?? null,
        managerMembershipId: slice.project?.ownerId ?? null,
        managerName,
        memberUserId: period.userId,
        memberName: period.user.name || period.user.email,
        memberEmail: period.user.email,
        periodStart: period.periodStart
          ? period.periodStart.toISOString().slice(0, 10)
          : null,
        periodEnd: period.periodEnd
          ? period.periodEnd.toISOString().slice(0, 10)
          : null,
        submittedAt: period.submittedAt,
        decidedAt: slice.decidedAt,
        durationMinutes: durationKey
          ? (durationByKey.get(durationKey) ?? 0)
          : 0,
        decidedByName,
        decision: decision?.decision ?? null,
        reason: decision?.reason ?? null,
      });
    }

    const counts = {
      submitted: rows.filter((r) => r.status === 'submitted').length,
      approved: rows.filter((r) => r.status === 'approved').length,
      rejected: rows.filter((r) => r.status === 'rejected').length,
      total: rows.length,
    };

    return {
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      status: statusFilter,
      counts,
      slices: rows,
    };
  }

  /**
   * Expand panel for one Reports → Approvals row.
   * Enforces the same project visibility as the report list.
   */
  async approvalsSliceDetail(
    organisationId: string,
    membership: AuthMembership,
    sliceId: string,
  ) {
    const slice = await this.prisma.timesheetPeriodSlice.findFirst({
      where: { id: sliceId, organisationId },
      select: { id: true, projectId: true },
    });
    if (!slice) {
      throw new NotFoundException('Approval item not found');
    }

    const projectVis = await this.visibility.projectWhere(
      organisationId,
      membership,
    );
    const canSeeAllProjects = Object.keys(projectVis).length === 0;
    if (!canSeeAllProjects) {
      if (!slice.projectId) {
        throw new NotFoundException('Approval item not found');
      }
      const visible = await this.prisma.project.findFirst({
        where: { id: slice.projectId, organisationId, ...projectVis },
        select: { id: true },
      });
      if (!visible) {
        throw new NotFoundException('Approval item not found');
      }
    }

    return loadSliceDetail(this.prisma, organisationId, sliceId);
  }

  /**
   * When departments are selected, limit report rows to the union of their
   * active people. An explicit person filter is intersected with that set.
   */
  private async scopedUserIds(
    organisationId: string,
    departmentIds?: string[],
    userIds?: string[],
  ): Promise<string[] | undefined> {
    const people = userIds?.length ? userIds : undefined;
    if (!departmentIds?.length) return people;
    const ids = await this.departments.userIdsInDepartments(
      organisationId,
      departmentIds,
    );
    if (!people) return ids;
    const allowed = new Set(ids);
    return people.filter((id) => allowed.has(id));
  }

  private async fetchLines(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    filters: {
      dateFrom: string;
      dateTo: string;
      clientIds?: string[];
      projectIds?: string[];
      userId?: string;
      userIds?: string[];
      taskId?: string;
      billable?: boolean;
      ticketType?: string;
      ticketIds?: string[];
      /** FINAL FIX 7 — default approved for report rollups */
      entryStatus?: 'approved' | 'pending' | 'all';
    },
  ): Promise<LineForReport[]> {
    try {
      return (await this.prisma.timeLine.findMany({
        where: await this.lineWhere(
          organisationId,
          membership,
          userId,
          filters,
        ),
        include: lineInclude,
        orderBy: { createdAt: 'asc' },
      })) as LineForReport[];
    } catch (error) {
      mapPrismaError(error);
    }
  }

  private async lineWhere(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    filters: {
      dateFrom: string;
      dateTo: string;
      clientIds?: string[];
      projectIds?: string[];
      userId?: string;
      userIds?: string[];
      taskId?: string;
      billable?: boolean;
      ticketType?: string;
      ticketIds?: string[];
      entryStatus?: 'approved' | 'pending' | 'all';
    },
  ): Promise<Prisma.TimeLineWhereInput> {
    const visibilityWhere = await this.visibility.timeLineReportWhere(
      organisationId,
      membership,
      userId,
    );

    const entryStatus = filters.entryStatus ?? 'approved';
    let statusFilter: Prisma.StringFilter | string | undefined;
    if (entryStatus === 'approved') {
      statusFilter = 'approved';
    } else if (entryStatus === 'pending') {
      statusFilter = { not: 'approved' };
    } else {
      statusFilter = undefined;
    }

    return {
      organisationId,
      AND: [
        visibilityWhere,
        {
          ...(filters.clientIds?.length
            ? { clientId: { in: filters.clientIds } }
            : {}),
          ...(filters.projectIds?.length
            ? { projectId: { in: filters.projectIds } }
            : {}),
          ...(filters.taskId ? { taskId: filters.taskId } : {}),
          ...(filters.ticketType ? { ticketType: filters.ticketType } : {}),
          ...(filters.ticketIds
            ? { ticketId: { in: filters.ticketIds } }
            : {}),
          ...(filters.billable !== undefined
            ? { billable: filters.billable }
            : {}),
          timeEntry: {
            organisationId,
            entryDate: {
              gte: new Date(filters.dateFrom),
              lte: new Date(filters.dateTo),
            },
            ...(filters.userIds
              ? { userId: { in: filters.userIds } }
              : filters.userId
                ? { userId: filters.userId }
                : {}),
            ...(statusFilter !== undefined ? { status: statusFilter } : {}),
          },
        },
      ],
    };
  }

  /**
   * Submitted minutes awaiting approval (matches Approvals queue).
   * Drafts/rejected are excluded — they are not in the queue.
   */
  private async sumPendingMinutes(
    organisationId: string,
    membership: AuthMembership,
    userId: string,
    filters: {
      dateFrom: string;
      dateTo: string;
      clientIds?: string[];
      projectIds?: string[];
      userId?: string;
      userIds?: string[];
      taskId?: string;
    },
  ): Promise<{ durationMinutes: number; billableMinutes: number }> {
    const base = await this.lineWhere(organisationId, membership, userId, {
      ...filters,
      entryStatus: 'all',
    });

    try {
      const lines = await this.prisma.timeLine.findMany({
        where: {
          AND: [
            base,
            { timeEntry: { status: 'submitted' } },
          ],
        },
        select: { durationMinutes: true, billable: true },
      });
      let durationMinutes = 0;
      let billableMinutes = 0;
      for (const line of lines) {
        durationMinutes += line.durationMinutes;
        if (line.billable) billableMinutes += line.durationMinutes;
      }
      return { durationMinutes, billableMinutes };
    } catch (error) {
      mapPrismaError(error);
    }
  }

  /**
   * FIX 6 — fill missing denormalised FKs from task → project → client.
   * Keeps grouping and rate lookup aligned with the commercial hierarchy.
   */
  private normalizeLine(line: LineForReport): NormalizedLine {
    const resolvedTaskId = line.taskId ?? line.task?.id ?? null;
    const resolvedProjectId =
      line.projectId ??
      line.task?.projectId ??
      line.project?.id ??
      null;
    const resolvedClientId =
      line.clientId ??
      line.project?.clientId ??
      line.client?.id ??
      null;

    return {
      ...line,
      taskId: resolvedTaskId,
      projectId: resolvedProjectId,
      clientId: resolvedClientId,
      resolvedTaskId,
      resolvedProjectId,
      resolvedClientId,
    };
  }

  private async managerLabelsByUserId(
    organisationId: string,
  ): Promise<Map<string, { key: string; label: string }>> {
    const memberships = await this.prisma.membership.findMany({
      where: { organisationId, status: 'active' },
      select: {
        userId: true,
        managerId: true,
        manager: {
          select: {
            id: true,
            user: { select: { name: true, email: true } },
          },
        },
      },
    });
    const map = new Map<string, { key: string; label: string }>();
    for (const m of memberships) {
      if (!m.managerId || !m.manager) {
        map.set(m.userId, {
          key: 'unassigned',
          label: 'No line manager',
        });
      } else {
        map.set(m.userId, {
          key: m.manager.id,
          label:
            m.manager.user.name ||
            m.manager.user.email ||
            'Manager',
        });
      }
    }
    return map;
  }

  private groupKey(
    groupBy:
      | 'project'
      | 'client'
      | 'user'
      | 'task'
      | 'manager'
      | 'department',
    line: NormalizedLine,
    managerByUserId?: Map<string, { key: string; label: string }> | null,
  ): {
    key: string;
    label: string;
    clientId: string | null;
    projectId: string | null;
    taskId: string | null;
    userId: string | null;
  } {
    if (groupBy === 'manager') {
      const info = managerByUserId?.get(line.timeEntry.userId);
      return {
        key: info?.key ?? 'unassigned',
        label: info?.label ?? 'No line manager',
        clientId: null,
        projectId: null,
        taskId: null,
        userId: null,
      };
    }
    if (groupBy === 'client') {
      return {
        key: line.resolvedClientId ?? 'unassigned',
        label: line.client?.name ?? 'Unassigned client',
        clientId: line.resolvedClientId,
        projectId: null,
        taskId: null,
        userId: null,
      };
    }
    if (groupBy === 'user') {
      return {
        key: line.timeEntry.userId,
        label:
          line.timeEntry.user.name ??
          line.timeEntry.user.email ??
          line.timeEntry.userId,
        clientId: null,
        projectId: null,
        taskId: null,
        userId: line.timeEntry.userId,
      };
    }
    if (groupBy === 'task') {
      return {
        key: line.resolvedTaskId ?? 'unassigned',
        label: line.task?.name ?? 'Unassigned task',
        clientId: line.resolvedClientId,
        projectId: line.resolvedProjectId,
        taskId: line.resolvedTaskId,
        userId: null,
      };
    }
    // department uses departmentGroupTargets; keep a safe fallback
    if (groupBy === 'department') {
      return {
        key: 'unassigned',
        label: 'Unassigned',
        clientId: null,
        projectId: null,
        taskId: null,
        userId: null,
      };
    }
    return {
      key: line.resolvedProjectId ?? 'unassigned',
      label: line.project?.name ?? 'Unassigned project',
      clientId: line.resolvedClientId,
      projectId: line.resolvedProjectId,
      taskId: null,
      userId: null,
    };
  }

  /** Active department memberships for users (multi-dept fan-out). */
  private async departmentsByUserId(
    organisationId: string,
    userIds: string[],
  ): Promise<Map<string, Array<{ id: string; name: string }>>> {
    const map = new Map<string, Array<{ id: string; name: string }>>();
    if (userIds.length === 0) return map;

    const rows = await this.prisma.departmentMember.findMany({
      where: {
        organisationId,
        membership: {
          organisationId,
          status: 'active',
          userId: { in: userIds },
        },
        department: { organisationId, status: 'active' },
      },
      select: {
        membership: { select: { userId: true } },
        department: { select: { id: true, name: true } },
      },
    });

    for (const row of rows) {
      const uid = row.membership.userId;
      const list = map.get(uid) ?? [];
      if (!list.some((d) => d.id === row.department.id)) {
        list.push({ id: row.department.id, name: row.department.name });
      }
      map.set(uid, list);
    }
    return map;
  }

  private departmentGroupTargets(
    userId: string,
    departmentsByUserId: Map<string, Array<{ id: string; name: string }>>,
  ): Array<{
    key: string;
    label: string;
    clientId: string | null;
    projectId: string | null;
    taskId: string | null;
    userId: string | null;
    departmentId: string | null;
  }> {
    const deps = departmentsByUserId.get(userId) ?? [];
    if (deps.length === 0) {
      return [
        {
          key: 'unassigned',
          label: 'Unassigned',
          clientId: null,
          projectId: null,
          taskId: null,
          userId: null,
          departmentId: null,
        },
      ];
    }
    return deps.map((d) => ({
      key: d.id,
      label: d.name,
      clientId: null,
      projectId: null,
      taskId: null,
      userId: null,
      departmentId: d.id,
    }));
  }

  /**
   * Revenue = hours × most-specific billable rate on the entry date.
   * Only for billable lines (FIX 5 inheritance). Non-billable → null.
   */
  private async lineRevenue(
    organisationId: string,
    line: NormalizedLine,
  ): Promise<{
    amount: Prisma.Decimal;
    rate: string;
    scope: string | null;
    currency: string | null;
  } | null> {
    const lookup = await this.rates.lookup(organisationId, {
      rateType: 'billable',
      date: line.timeEntry.entryDate.toISOString(),
      clientId: line.resolvedClientId ?? undefined,
      projectId: line.resolvedProjectId ?? undefined,
      userId: line.timeEntry.userId,
      taskId: line.resolvedTaskId ?? undefined,
    });

    if (!lookup.amount) {
      return null;
    }

    const hourly = new Prisma.Decimal(lookup.amount);
    const hours = new Prisma.Decimal(line.durationMinutes).div(60);
    return {
      amount: hourly.mul(hours),
      rate: lookup.amount,
      scope: lookup.matchedScope,
      currency: lookup.currency,
    };
  }

  /**
   * Admin/owner (rate:view) always commercial.
   * Managers (report:view) only when org.managersCanSeeMargin is true.
   */
  private async resolveCommercial(
    organisationId: string,
    membership: AuthMembership,
  ): Promise<boolean> {
    if (can(membership.permissions, 'rate', 'view')) return true;
    if (!can(membership.permissions, 'report', 'view')) return false;
    const org = await this.prisma.organisation.findUnique({
      where: { id: organisationId },
      select: { managersCanSeeMargin: true },
    });
    return org?.managersCanSeeMargin === true;
  }

  /**
   * STEP 3 — cost = hours × most-specific cost rate (all approved hours).
   */
  private async lineCost(
    organisationId: string,
    line: NormalizedLine,
  ): Promise<{
    amount: Prisma.Decimal;
    rate: string;
    scope: string | null;
    currency: string | null;
  } | null> {
    const lookup = await this.rates.lookup(organisationId, {
      rateType: 'cost',
      date: line.timeEntry.entryDate.toISOString(),
      clientId: line.resolvedClientId ?? undefined,
      projectId: line.resolvedProjectId ?? undefined,
      userId: line.timeEntry.userId,
      taskId: line.resolvedTaskId ?? undefined,
    });

    if (!lookup.amount) {
      return null;
    }

    const hourly = new Prisma.Decimal(lookup.amount);
    const hours = new Prisma.Decimal(line.durationMinutes).div(60);
    return {
      amount: hourly.mul(hours),
      rate: lookup.amount,
      scope: lookup.matchedScope,
      currency: lookup.currency,
    };
  }

  /** Whole calendar days between two instants in an IANA timezone (0 = today). */
  private calendarAgeDays(
    opened: Date,
    asOf: Date,
    timeZone: string,
  ): number {
    const ymd = (d: Date) => {
      try {
        return new Intl.DateTimeFormat('en-CA', {
          timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(d);
      } catch {
        return new Intl.DateTimeFormat('en-CA', {
          timeZone: 'UTC',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(d);
      }
    };
    const openParts = ymd(opened).split('-').map(Number);
    const asOfParts = ymd(asOf).split('-').map(Number);
    const openUtc = Date.UTC(openParts[0]!, openParts[1]! - 1, openParts[2]!);
    const asOfUtc = Date.UTC(asOfParts[0]!, asOfParts[1]! - 1, asOfParts[2]!);
    return Math.max(0, Math.floor((asOfUtc - openUtc) / 86_400_000));
  }

  /**
   * STEP 3 Rank 2 — compare budget burn % vs timeline elapsed %.
   * watch when burn exceeds timeline by >10pp; overrunning by >25pp or over budget.
   */
  private budgetBurnSignal(input: {
    budgetHours: number | null;
    actualHours: number;
    startDate: Date | null;
    endDate: Date | null;
    asOf: Date;
  }): {
    budgetBurnPct: number | null;
    timelineElapsedPct: number | null;
    burnSignal: 'on_track' | 'watch' | 'overrunning' | 'unknown';
  } {
    const budgetBurnPct =
      input.budgetHours != null && input.budgetHours > 0
        ? Number(
            ((input.actualHours / input.budgetHours) * 100).toFixed(1),
          )
        : null;

    let timelineElapsedPct: number | null = null;
    if (input.startDate && input.endDate) {
      const start = input.startDate.getTime();
      const end = input.endDate.getTime();
      const asOf = input.asOf.getTime();
      const span = end - start;
      if (span > 0) {
        timelineElapsedPct = Number(
          (Math.min(Math.max((asOf - start) / span, 0), 1.5) * 100).toFixed(
            1,
          ),
        );
      }
    }

    let burnSignal: 'on_track' | 'watch' | 'overrunning' | 'unknown' =
      'unknown';
    if (budgetBurnPct != null && timelineElapsedPct != null) {
      const delta = budgetBurnPct - timelineElapsedPct;
      if (input.budgetHours != null && input.actualHours > input.budgetHours) {
        burnSignal = 'overrunning';
      } else if (delta > 25) {
        burnSignal = 'overrunning';
      } else if (delta > 10) {
        burnSignal = 'watch';
      } else {
        burnSignal = 'on_track';
      }
    } else if (
      input.budgetHours != null &&
      input.actualHours > input.budgetHours
    ) {
      burnSignal = 'overrunning';
    }

    return { budgetBurnPct, timelineElapsedPct, burnSignal };
  }

  /**
   * Available minutes in range from working calendar, else Mon–Fri × 8h.
   */
  private availableMinutesInRange(
    dateFrom: string,
    dateTo: string,
    calendar: {
      weeklyHours: Prisma.Decimal | null;
      workdays: string | null;
    } | null,
  ): number {
    const workdaySet = this.parseWorkdays(calendar?.workdays);
    const dayCount = this.countWorkdays(dateFrom, dateTo, workdaySet);
    if (dayCount <= 0) return 0;

    if (calendar?.weeklyHours != null) {
      const weekly = Number(calendar.weeklyHours);
      if (Number.isFinite(weekly) && weekly > 0) {
        const hoursPerDay = weekly / workdaySet.size;
        return Math.round(dayCount * hoursPerDay * 60);
      }
    }

    return dayCount * 8 * 60;
  }

  private parseWorkdays(raw: string | null | undefined): Set<number> {
    // JS getDay(): 0=Sun … 6=Sat
    const defaultSet = new Set([1, 2, 3, 4, 5]);
    if (!raw || !raw.trim()) return defaultSet;
    const map: Record<string, number> = {
      sun: 0,
      mon: 1,
      tue: 2,
      wed: 3,
      thu: 4,
      fri: 5,
      sat: 6,
    };
    const normalised = raw.toLowerCase().replace(/\s+/g, '');
    if (normalised.includes('-')) {
      const [a, b] = normalised.split('-');
      const start = map[a.slice(0, 3)];
      const end = map[b.slice(0, 3)];
      if (start == null || end == null) return defaultSet;
      const set = new Set<number>();
      let d = start;
      for (let i = 0; i < 7; i += 1) {
        set.add(d);
        if (d === end) break;
        d = (d + 1) % 7;
      }
      return set.size ? set : defaultSet;
    }
    const parts = normalised.split(/[,;/|]+/).filter(Boolean);
    const set = new Set<number>();
    for (const p of parts) {
      const d = map[p.slice(0, 3)];
      if (d != null) set.add(d);
    }
    return set.size ? set : defaultSet;
  }

  private countWorkdays(
    dateFrom: string,
    dateTo: string,
    workdays: Set<number>,
  ): number {
    const start = new Date(`${dateFrom}T12:00:00Z`);
    const end = new Date(`${dateTo}T12:00:00Z`);
    if (end < start) return 0;
    let count = 0;
    const cur = new Date(start);
    while (cur <= end) {
      if (workdays.has(cur.getUTCDay())) count += 1;
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return count;
  }

  private minutesToHours(minutes: number): string {
    return new Prisma.Decimal(minutes).div(60).toFixed(2);
  }

  /** Compare money the same way the UI shows it (2 decimal places). */
  private moneyMatches(a: Prisma.Decimal, b: Prisma.Decimal): boolean {
    return a.toFixed(2) === b.toFixed(2);
  }

  private assertDateRange(dateFrom: string, dateTo: string): void {
    if (new Date(dateTo) < new Date(dateFrom)) {
      throw new BadRequestException('dateTo cannot be before dateFrom');
    }
  }
}
