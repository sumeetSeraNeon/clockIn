'use client';

import { useEffect, useMemo, useState } from 'react';
import { ApprovalsReportPanel } from '@/components/reports/ApprovalsReportPanel';
import { CrReportPanel } from '@/components/reports/CrReportPanel';
import { DepartmentRosterPanel } from '@/components/reports/DepartmentRosterPanel';
import { BudgetReportPanel } from '@/components/reports/BudgetReportPanel';
import { ReportDetailedTable } from '@/components/reports/ReportDetailedTable';
import { ReportSummaryPanel } from '@/components/reports/ReportSummaryPanel';
import { UtilisationPanel } from '@/components/reports/UtilisationPanel';
import { DateTextField } from '@/components/common/DateTextField';
import { EmptyState } from '@/components/common/EmptyState';
import { PageHeader } from '@/components/common/PageHeader';
import { Pagination } from '@/components/common/Pagination';
import { ListSkeleton } from '@/components/common/Skeleton';
import { useToast } from '@/components/common/Toast';
import { Button } from '@/components/ui/Button';
import { FilterMultiSelect } from '@/components/ui/FilterMultiSelect';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { api } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import {
  rangeForPreset,
  toDateParam,
  weekRange,
  type DatePreset,
} from '@/lib/date-range';
import { downloadCsv } from '@/lib/download-csv';
import {
  useReportApprovals,
  useReportBudget,
  useReportCr,
  useReportDetailed,
  useReportSummary,
  useReportUtilisation,
  type ReportFiltersState,
  type UtilisationFiltersState,
} from '@/lib/use-reports';
import { useAuth } from '@/lib/auth-context';
import { usePermissions } from '@/lib/use-permissions';
import type {
  Client,
  Member,
  Paginated,
  Project,
  ReportGroupBy,
  Task,
  DepartmentSummary,
} from '@/types/api';

type Tab =
  | 'summary'
  | 'detailed'
  | 'utilisation'
  | 'budget'
  | 'approvals'
  | 'cr';

const TAB_DESCRIPTIONS: Record<Tab, string> = {
  summary: 'Approved hours and profitability for the range.',
  detailed: 'Every approved time line in the range.',
  utilisation: 'How full people’s months are.',
  budget: 'Hour burn vs project timeline.',
  approvals: 'Timesheet approval pipeline.',
  cr: 'Change Request value, aging, and hours.',
};

const GROUP_BY_OPTIONS: { value: ReportGroupBy; label: string }[] = [
  { value: 'project', label: 'Project' },
  { value: 'client', label: 'Client' },
  { value: 'user', label: 'Person' },
  { value: 'department', label: 'Department' },
];

function coerceGroupBy(value: ReportGroupBy): ReportGroupBy {
  return GROUP_BY_OPTIONS.some((o) => o.value === value) ? value : 'project';
}

/** Utilisation (singular API) only applies a filter when exactly one id is selected. */
function singleOrAll(ids: string[]): string | 'all' {
  return ids.length === 1 ? ids[0]! : 'all';
}

function defaultFilters(): ReportFiltersState {
  const { from, to } = weekRange();
  return {
    dateFrom: toDateParam(from),
    dateTo: toDateParam(to),
    groupBy: 'project',
    clientIds: [],
    projectIds: [],
    userIds: [],
    departmentIds: [],
    taskId: 'all',
    billable: 'all',
    entryStatus: 'approved',
    approvalStatus: 'all',
  };
}

function currentYearMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * List 12 — Reports (summary, detailed, CSV, utilisation estimate).
 */
export default function ReportsPage() {
  const toast = useToast();
  const { me } = useAuth();
  const { can } = usePermissions();
  const canView = can('report', 'view');
  const canViewMembers = can('member', 'view');
  const canViewRates = can('rate', 'view');
  const showCommercial =
    canViewRates || me?.organisation?.managersCanSeeMargin === true;

  const [tab, setTab] = useState<Tab>('summary');
  const [filters, setFilters] = useState<ReportFiltersState>(defaultFilters);
  const [datePreset, setDatePreset] = useState<DatePreset>('this_week');
  const [utilFilters, setUtilFilters] = useState<UtilisationFiltersState>({
    yearMonth: currentYearMonth(),
    departmentId: 'all',
    userId: 'all',
    managerId: 'all',
    clientId: 'all',
    projectId: 'all',
  });
  const [page, setPage] = useState(1);

  const [clients, setClients] = useState<Client[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [departments, setDepartments] = useState<DepartmentSummary[]>([]);

  const summary = useReportSummary(
    filters,
    canView && tab === 'summary',
  );
  const summaryProjects = useReportSummary(
    { ...filters, groupBy: 'project' },
    canView && tab === 'summary',
  );
  const summaryTasks = useReportSummary(
    { ...filters, groupBy: 'task' },
    canView && tab === 'summary',
  );
  const summaryUsers = useReportSummary(
    { ...filters, groupBy: 'user' },
    canView && tab === 'summary',
  );
  const summaryDepartments = useReportSummary(
    { ...filters, groupBy: 'department' },
    canView && tab === 'summary',
  );
  const summaryClients = useReportSummary(
    { ...filters, groupBy: 'client' },
    canView && tab === 'summary',
  );
  const summaryUtilYearMonth = filters.dateTo.slice(0, 7);
  const summaryUtilisation = useReportUtilisation(
    {
      yearMonth: summaryUtilYearMonth,
      departmentId: singleOrAll(filters.departmentIds),
      userId: singleOrAll(filters.userIds),
      managerId: 'all',
      clientId: singleOrAll(filters.clientIds),
      projectId: singleOrAll(filters.projectIds),
    },
    canView && tab === 'summary',
  );
  const detailed = useReportDetailed(
    filters,
    page,
    25,
    canView && tab === 'detailed',
  );
  const budget = useReportBudget(filters, canView && tab === 'budget');
  const approvals = useReportApprovals(
    filters,
    canView && tab === 'approvals',
  );
  const utilisation = useReportUtilisation(
    utilFilters,
    canView && tab === 'utilisation',
  );

  const utilManagerOptions = useMemo(() => {
    const opts: { id: string; label: string }[] = [];
    const seen = new Set<string>();
    const byId = new Map(members.map((m) => [m.id, m]));
    for (const m of members) {
      if (!m.managerId || seen.has(m.managerId)) continue;
      seen.add(m.managerId);
      const manager = byId.get(m.managerId);
      opts.push({
        id: m.managerId,
        label: manager?.user.name || manager?.user.email || 'Manager',
      });
    }
    return opts.sort((a, b) => a.label.localeCompare(b.label));
  }, [members]);

  function patchUtilFilters(patch: Partial<UtilisationFiltersState>) {
    setUtilFilters((prev) => ({ ...prev, ...patch }));
  }
  const cr = useReportCr(filters, canView && tab === 'cr');

  useEffect(() => {
    if (!canView) return;
    let cancelled = false;

    async function loadLookups() {
      try {
        const [clientsRes, projectsRes, tasksRes] = await Promise.all([
          api<Paginated<Client>>('/clients?pageSize=100&status=active'),
          api<Paginated<Project>>('/projects?pageSize=100&status=active'),
          api<Paginated<Task>>('/tasks?pageSize=100&status=open'),
        ]);
        let membersData: Member[] = [];
        if (canViewMembers) {
          const membersRes = await api<Paginated<Member>>(
            '/members?pageSize=100&status=active',
          );
          membersData = membersRes.data ?? [];
        }
        const departmentsRes = await api<{ data: DepartmentSummary[] }>(
          '/departments?status=active',
        );
        if (!cancelled) {
          setClients(clientsRes.data ?? []);
          setProjects(projectsRes.data ?? []);
          setTasks(tasksRes.data ?? []);
          setMembers(membersData);
          setDepartments(departmentsRes.data ?? []);
        }
      } catch {
        if (!cancelled) {
          setClients([]);
          setProjects([]);
          setTasks([]);
          setMembers([]);
        }
      }
    }

    void loadLookups();
    return () => {
      cancelled = true;
    };
  }, [canView, canViewMembers]);

  function patchFilters(patch: Partial<ReportFiltersState>) {
    setPage(1);
    setFilters((prev) => {
      const next = { ...prev, ...patch };
      if (patch.groupBy) next.groupBy = coerceGroupBy(patch.groupBy);
      return next;
    });
  }

  function applyDatePreset(preset: DatePreset) {
    setDatePreset(preset);
    if (preset === 'custom') return;
    const { from, to } = rangeForPreset(preset);
    patchFilters({
      dateFrom: toDateParam(from),
      dateTo: toDateParam(to),
    });
  }

  const clientOptions = useMemo(
    () => clients.map((c) => ({ value: c.id, label: c.name })),
    [clients],
  );

  const projectOptions = useMemo(() => {
    const scoped =
      filters.clientIds.length > 0
        ? projects.filter((p) => filters.clientIds.includes(p.clientId))
        : projects;
    return scoped.map((p) => ({ value: p.id, label: p.name }));
  }, [projects, filters.clientIds]);

  const departmentOptions = useMemo(
    () => departments.map((d) => ({ value: d.id, label: d.name })),
    [departments],
  );

  const personOptions = useMemo(() => {
    const scoped =
      filters.departmentIds.length > 0
        ? members.filter((m) =>
            (m.departments ?? []).some((d) =>
              filters.departmentIds.includes(d.id),
            ),
          )
        : members;
    return scoped.map((m) => ({
      value: m.userId,
      label: m.user.name || m.user.email,
    }));
  }, [members, filters.departmentIds]);

  function handleExportCsv() {
    if (tab === 'cr') {
      toast.error('CSV export is not available for the CR dashboard yet');
      return;
    }
    if (tab === 'detailed') {
      if (detailed.data.length === 0) {
        toast.error('Nothing to export on this page');
        return;
      }
      downloadCsv(
        `clockin-detailed-${filters.dateFrom}-${filters.dateTo}.csv`,
        detailed.data.map((row) => ({
          date: String(row.entryDate).slice(0, 10),
          person: row.userName || row.userEmail,
          email: row.userEmail,
          client: row.clientName,
          project: row.projectName,
          task: row.taskName,
          durationMinutes: row.durationMinutes,
          billable: row.billable,
          revenue: row.revenue,
          currency: row.currency ?? 'GBP',
          description: row.description,
        })),
      );
      toast.success('CSV downloaded (current page)');
      return;
    }

    if (tab === 'approvals') {
      if (!approvals.data || approvals.data.slices.length === 0) {
        toast.error('Nothing to export');
        return;
      }
      downloadCsv(
        `clockin-approvals-${filters.dateFrom}-${filters.dateTo}.csv`,
        approvals.data.slices.map((row) => ({
          member: row.memberName,
          email: row.memberEmail,
          project: row.projectName,
          manager: row.managerName,
          periodStart: row.periodStart,
          periodEnd: row.periodEnd,
          status: row.status,
          submittedAt: row.submittedAt,
          decidedAt: row.decidedAt,
        })),
      );
      toast.success('CSV downloaded');
      return;
    }

    if (tab === 'budget') {
      if (!budget.data || budget.data.projects.length === 0) {
        toast.error('Nothing to export');
        return;
      }
      downloadCsv(
        `clockin-budget-${filters.dateFrom}-${filters.dateTo}.csv`,
        budget.data.projects.map((row) => ({
          project: row.projectName,
          code: row.projectCode,
          budgetHours: row.budgetHours,
          actualHours: row.actualHours,
          remainingBudgetHours: row.remainingBudgetHours,
          budgetBurnPct: row.budgetBurnPct,
          timelineElapsedPct: row.timelineElapsedPct,
          burnSignal: row.burnSignal,
          startDate: row.startDate,
          endDate: row.endDate,
          overBudgetActual: row.overBudgetActual,
          entryStatus: budget.data!.entryStatus,
          ...(budget.data!.commercial
            ? {
                budgetValue: row.budgetValue,
                recognisedRevenue: row.recognisedRevenue,
                resourceCost: row.resourceCost,
                remainingBudgetValue: row.remainingBudgetValue,
                forecastMargin: row.forecastMargin,
                currency: row.currency,
              }
            : {}),
        })),
      );
      toast.success('CSV downloaded');
      return;
    }

    if (tab === 'utilisation') {
      if (
        !utilisation.data ||
        utilisation.data.missingCapacity ||
        utilisation.data.people.length === 0
      ) {
        toast.error('Nothing to export');
        return;
      }
      downloadCsv(
        `clockin-utilisation-${utilisation.data.yearMonth}.csv`,
        utilisation.data.people.map((row) => ({
          resource: row.userName || row.userEmail,
          email: row.userEmail,
          hours: row.plannedHours,
          leaveDays: row.leaveDays,
          leaveHours: row.leaveHours,
          total: row.availableHours,
          timeTracked: row.trackedHours,
          utilisationPct: row.utilisationPct,
        })),
      );
      toast.success('CSV downloaded');
      return;
    }

    if (!summary.data || summary.data.groups.length === 0) {
      toast.error('Nothing to export');
      return;
    }
    const commercial = summary.data.commercial === true;
    downloadCsv(
      `clockin-summary-${filters.dateFrom}-${filters.dateTo}.csv`,
      summary.data.groups.map((g) => ({
        label: g.label,
        durationMinutes: g.durationMinutes,
        billableMinutes: g.billableMinutes,
        nonBillableMinutes: g.nonBillableMinutes,
        revenue: commercial ? g.revenue : undefined,
        cost: commercial ? g.cost : undefined,
        margin: commercial ? g.margin : undefined,
        marginPercent: commercial ? g.marginPercent : undefined,
        currency: commercial ? (g.currency ?? 'GBP') : undefined,
      })),
    );
    toast.success('CSV downloaded');
  }

  if (!canView) {
    return (
      <div className="mx-auto max-w-6xl">
        <PageHeader
          title="Reports"
          description="Hours, billable mix, and revenue for your organisation. Revenue uses approved time only."
          helpKey="reports"
        />
        <EmptyState
          title="No access"
          description="You need the report:view permission. Ask an owner or admin."
        />
      </div>
    );
  }

  const loading =
    tab === 'detailed'
      ? detailed.loading
      : tab === 'utilisation'
        ? utilisation.loading
        : tab === 'budget'
          ? budget.loading
          : tab === 'approvals'
            ? approvals.loading
            : tab === 'cr'
              ? cr.loading
              : summary.loading;
  const error =
    tab === 'detailed'
      ? detailed.error
      : tab === 'utilisation'
        ? utilisation.error
        : tab === 'budget'
          ? budget.error
          : tab === 'approvals'
            ? approvals.error
            : tab === 'cr'
              ? cr.error
              : summary.error;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Reports"
        description={TAB_DESCRIPTIONS[tab]}
        helpKey="reports"
        actions={
          <Button type="button" variant="secondary" onClick={handleExportCsv}>
            Export CSV
          </Button>
        }
      />

      <div className="inline-flex flex-wrap rounded-md border border-border/80 bg-paper p-0.5">
        {(
          [
            ['summary', 'Summary'],
            ['detailed', 'Detailed'],
            ['utilisation', 'Utilisation'],
            ['budget', 'Budget'],
            ['approvals', 'Approvals'],
            ['cr', 'CR'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={cn(
              'rounded-lg px-3 py-1.5 text-sm font-medium transition',
              tab === id
                ? 'bg-card text-ink shadow-sm'
                : 'text-slate hover:text-ink',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="space-y-3 rounded-lg border border-border/80 bg-card px-4 py-4 sm:px-5">
        {tab === 'utilisation' ? (
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1 text-xs text-slate">
              Month
              <Input
                type="month"
                value={utilFilters.yearMonth}
                onChange={(e) => patchUtilFilters({ yearMonth: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate">
              Client
              <Select
                value={utilFilters.clientId}
                onChange={(e) => patchUtilFilters({ clientId: e.target.value })}
              >
                <option value="all">All clients</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate">
              Project
              <Select
                value={utilFilters.projectId}
                onChange={(e) =>
                  patchUtilFilters({ projectId: e.target.value })
                }
              >
                <option value="all">All projects</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate">
              Department
              <Select
                value={utilFilters.departmentId}
                onChange={(e) =>
                  patchUtilFilters({ departmentId: e.target.value })
                }
              >
                <option value="all">All departments</option>
                {departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate">
              Manager
              <Select
                value={utilFilters.managerId}
                onChange={(e) =>
                  patchUtilFilters({ managerId: e.target.value })
                }
              >
                <option value="all">All managers</option>
                {utilManagerOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-slate">
              Person
              <Select
                value={utilFilters.userId}
                onChange={(e) => patchUtilFilters({ userId: e.target.value })}
              >
                <option value="all">Anyone</option>
                {members.map((m) => (
                  <option key={m.id} value={m.userId}>
                    {m.user.name || m.user.email}
                  </option>
                ))}
              </Select>
            </label>
          </div>
        ) : (
          <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1 text-xs text-slate">
              Date range
              <Select
                value={datePreset}
                onChange={(e) =>
                  applyDatePreset(e.target.value as DatePreset)
                }
              >
                <option value="this_week">This week</option>
                <option value="last_week">Last week</option>
                <option value="this_month">This month</option>
                <option value="last_month">Last month</option>
                <option value="this_quarter">This quarter</option>
                <option value="last_quarter">Last quarter</option>
                <option value="custom">Custom</option>
              </Select>
            </label>

            {datePreset === 'custom' ? (
              <>
                <label className="flex flex-col gap-1 text-xs text-slate">
                  From
                  <DateTextField
                    value={filters.dateFrom}
                    onChange={(dateFrom) => {
                      setDatePreset('custom');
                      patchFilters({ dateFrom });
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-slate">
                  To
                  <DateTextField
                    value={filters.dateTo}
                    onChange={(dateTo) => {
                      setDatePreset('custom');
                      patchFilters({ dateTo });
                    }}
                  />
                </label>
              </>
            ) : null}

            {tab === 'summary' ? (
              <label className="flex flex-col gap-1 text-xs text-slate">
                Group by
                <Select
                  value={coerceGroupBy(filters.groupBy)}
                  onChange={(e) =>
                    patchFilters({
                      groupBy: e.target.value as ReportGroupBy,
                    })
                  }
                >
                  {GROUP_BY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </label>
            ) : null}

            <label className="flex flex-col gap-1 text-xs text-slate">
              Client
              <FilterMultiSelect
                options={clientOptions}
                value={filters.clientIds}
                onChange={(clientIds) => {
                  const allowedProjects =
                    clientIds.length === 0
                      ? filters.projectIds
                      : filters.projectIds.filter((id) => {
                          const project = projects.find((p) => p.id === id);
                          return (
                            project != null &&
                            clientIds.includes(project.clientId)
                          );
                        });
                  patchFilters({
                    clientIds,
                    projectIds: allowedProjects,
                  });
                }}
                allLabel="All clients"
                searchPlaceholder="Search clients…"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs text-slate">
              Project
              <FilterMultiSelect
                options={projectOptions}
                value={filters.projectIds}
                onChange={(projectIds) => patchFilters({ projectIds })}
                allLabel="All projects"
                searchPlaceholder="Search projects…"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs text-slate">
              Department
              <FilterMultiSelect
                options={departmentOptions}
                value={filters.departmentIds}
                onChange={(departmentIds) => {
                  const allowedUsers =
                    departmentIds.length === 0
                      ? filters.userIds
                      : filters.userIds.filter((userId) => {
                          const member = members.find(
                            (m) => m.userId === userId,
                          );
                          return (member?.departments ?? []).some((d) =>
                            departmentIds.includes(d.id),
                          );
                        });
                  patchFilters({
                    departmentIds,
                    userIds: allowedUsers,
                  });
                }}
                allLabel="All departments"
                searchPlaceholder="Search departments…"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs text-slate">
              Person
              <FilterMultiSelect
                options={personOptions}
                value={filters.userIds}
                onChange={(userIds) => patchFilters({ userIds })}
                allLabel="Anyone"
                searchPlaceholder="Search people…"
              />
            </label>

            {tab === 'detailed' ? (
              <>
                <label className="flex flex-col gap-1 text-xs text-slate">
                  Task
                  <Select
                    value={filters.taskId}
                    onChange={(e) => patchFilters({ taskId: e.target.value })}
                  >
                    <option value="all">All tasks</option>
                    {tasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="flex flex-col gap-1 text-xs text-slate">
                  Billable
                  <Select
                    value={filters.billable}
                    onChange={(e) =>
                      patchFilters({
                        billable: e.target
                          .value as ReportFiltersState['billable'],
                      })
                    }
                  >
                    <option value="all">All</option>
                    <option value="true">Billable</option>
                    <option value="false">Non-billable</option>
                  </Select>
                </label>
              </>
            ) : null}

            {tab === 'budget' ? (
              <label className="flex flex-col gap-1 text-xs text-slate">
                Time status
                <Select
                  value={filters.entryStatus ?? 'approved'}
                  onChange={(e) =>
                    patchFilters({
                      entryStatus: e.target
                        .value as ReportFiltersState['entryStatus'],
                    })
                  }
                >
                  <option value="approved">Approved</option>
                  <option value="pending">Pending</option>
                  <option value="all">All</option>
                </Select>
              </label>
            ) : null}

            {tab === 'approvals' ? (
              <label className="flex flex-col gap-1 text-xs text-slate">
                Slice status
                <Select
                  value={filters.approvalStatus ?? 'all'}
                  onChange={(e) =>
                    patchFilters({
                      approvalStatus: e.target
                        .value as ReportFiltersState['approvalStatus'],
                    })
                  }
                >
                  <option value="all">All</option>
                  <option value="submitted">Waiting</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                </Select>
              </label>
            ) : null}
          </div>
        )}

      </div>

      {filters.departmentIds.length === 1 ? (
        <DepartmentRosterPanel
          departmentId={filters.departmentIds[0]!}
          dateFrom={filters.dateFrom}
          dateTo={filters.dateTo}
        />
      ) : null}

      {loading ? (
        <ListSkeleton rows={6} />
      ) : error ? (
        <div className="rounded-lg border border-border/80 bg-card px-5 py-6">
          <p className="text-sm font-medium text-danger">{error}</p>
          <Button
            type="button"
            variant="secondary"
            className="mt-4"
            onClick={() => {
              summary.reload();
              detailed.reload();
              utilisation.reload();
              budget.reload();
              approvals.reload();
              cr.reload();
            }}
          >
            Try again
          </Button>
        </div>
      ) : tab === 'summary' && summary.data ? (
        <ReportSummaryPanel
          report={summary.data}
          projectGroups={summaryProjects.data?.groups ?? []}
          taskGroups={summaryTasks.data?.groups ?? []}
          userGroups={summaryUsers.data?.groups ?? []}
          departmentGroups={summaryDepartments.data?.groups ?? []}
          clientGroups={summaryClients.data?.groups ?? []}
          utilisationPeople={summaryUtilisation.data?.people ?? []}
          members={members}
        />
      ) : tab === 'utilisation' && utilisation.data ? (
        <UtilisationPanel report={utilisation.data} members={members} />
      ) : tab === 'budget' && budget.data ? (
        <BudgetReportPanel report={budget.data} />
      ) : tab === 'approvals' && approvals.data ? (
        <ApprovalsReportPanel report={approvals.data} />
      ) : tab === 'cr' && cr.data ? (
        <CrReportPanel report={cr.data} />
      ) : tab === 'detailed' ? (
        detailed.data.length === 0 ? (
          <EmptyState
            title="No approved lines in range"
            description="Only approved time appears here. Submit and approve timesheets, or adjust filters."
          />
        ) : (
          <>
            <p className="rounded-lg border border-border/80 bg-paper px-4 py-3 text-sm text-slate">
              Only approved time. Revenue uses the rate on the entry date.
            </p>
            <ReportDetailedTable
              rows={detailed.data}
              commercial={showCommercial}
            />
            <Pagination
              page={page}
              totalPages={detailed.totalPages}
              total={detailed.total}
              pageSize={25}
              onPageChange={setPage}
            />
          </>
        )
      ) : (
        <EmptyState
          title="No data"
          description="Nothing matched these filters."
        />
      )}
    </div>
  );
}
