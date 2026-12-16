'use client';

import { Fragment, useMemo, useState } from 'react';
import { ResponsiveBar } from '@nivo/bar';
import { Stat } from '@/app/(app)/dashboard/Stat';
import {
  ExpandDetailRow,
  ExpandToggle,
} from '@/components/common/ExpandableRow';
import { InfoTip } from '@/components/common/InfoTip';
import { Pagination } from '@/components/common/Pagination';
import {
  ChartControls,
  ChartFootnote,
  defaultChartControls,
  type ChartControlsValue,
  type ChartSortOption,
} from '@/components/reports/ChartControls';
import { ChartTooltip } from '@/components/reports/ChartTooltip';
import { formatDisplayDate } from '@/lib/date-range';
import { selectChartRows } from '@/lib/chart-selection';
import { formatMoney } from '@/lib/format-money';
import { CHART_COLORS, nivoTheme } from '@/lib/nivo-theme';
import { useClientPagination } from '@/lib/use-client-pagination';
import type { BudgetReportResponse, BudgetReportProjectRow } from '@/types/api';

type BudgetReportPanelProps = {
  report: BudgetReportResponse;
};

const BUDGET_SORT_OPTIONS: ChartSortOption[] = [
  { value: 'risk', label: 'Most at risk' },
  { value: 'burn', label: 'Budget burn' },
  { value: 'name', label: 'Name' },
];

function fmtHours(value: number | null | undefined) {
  if (value === null || value === undefined) return '—';
  return `${Number(value).toFixed(2)}h`;
}

function fmtPct(value: number | null | undefined) {
  if (value === null || value === undefined) return '—';
  return `${Number(value).toFixed(0)}%`;
}

function fmtMoneyCell(
  value: string | null | undefined,
  currency: string | null | undefined,
) {
  if (value === null || value === undefined) return '—';
  return formatMoney(value, currency ?? 'GBP');
}

function signalLabel(signal: BudgetReportProjectRow['burnSignal']) {
  switch (signal) {
    case 'on_track':
      return {
        text: 'On track',
        className: 'bg-success/10 text-success',
      };
    case 'watch':
      return {
        text: 'Watch',
        className: 'bg-amber-100 text-amber-800',
      };
    case 'overrunning':
      return {
        text: 'Overrunning',
        className: 'bg-coral/15 text-coral',
      };
    default:
      return { text: '—', className: 'bg-muted text-slate' };
  }
}

function rowFlags(row: BudgetReportProjectRow): string {
  if (row.budgetHours == null && row.budgetValue == null) return 'No budget set';
  const parts = [
    row.overBudgetEstimate ? 'Over estimate' : null,
    row.overBudgetActual ? 'Over budget' : null,
    row.tasks.some((t) => t.underEstimate) ? 'Under-estimate tasks' : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : '—';
}

function budgetChartMetric(
  sort: string,
  p: BudgetReportProjectRow,
): number | null {
  if (sort === 'burn') {
    return p.budgetBurnPct ?? null;
  }
  if (sort === 'risk') {
    if (p.budgetBurnPct == null || p.timelineElapsedPct == null) return null;
    return p.budgetBurnPct - p.timelineElapsedPct;
  }
  return null;
}

/**
 * Budget burn vs timeline — Summary-style KPIs, horizontal chart, aligned table.
 * Commercial roles also see project value, revenue, cost, remaining £, forecast margin.
 */
export function BudgetReportPanel({ report }: BudgetReportPanelProps) {
  const commercial = report.commercial === true;
  const currency =
    report.projects.find((p) => p.currency)?.currency ?? 'GBP';
  const [chartCtrl, setChartCtrl] = useState<ChartControlsValue>(() =>
    defaultChartControls('risk'),
  );
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const withBudget = useMemo(
    () => report.projects.filter((p) => p.budgetHours != null),
    [report.projects],
  );

  const resetKey = `${report.dateFrom}|${report.dateTo}|${report.projects.length}`;
  const { page, setPage, pageRows, total, totalPages, pageSize } =
    useClientPagination(report.projects, { pageSize: 25, resetKey });

  const kpis = useMemo(() => {
    const overBudget = report.projects.filter((p) => p.overBudgetActual).length;
    let onTrack = 0;
    let watch = 0;
    let overrunning = 0;
    for (const p of withBudget) {
      if (p.burnSignal === 'on_track') onTrack += 1;
      else if (p.burnSignal === 'watch') watch += 1;
      else if (p.burnSignal === 'overrunning') overrunning += 1;
    }
    let totalValue = 0;
    let totalRevenue = 0;
    let totalCost = 0;
    let withValue = 0;
    for (const p of report.projects) {
      if (p.budgetValue != null) {
        withValue += 1;
        totalValue += Number(p.budgetValue);
      }
      if (p.recognisedRevenue != null) totalRevenue += Number(p.recognisedRevenue);
      if (p.resourceCost != null) totalCost += Number(p.resourceCost);
    }
    return {
      total: report.projects.length,
      withBudget: withBudget.length,
      overBudget,
      onTrack,
      watch,
      overrunning,
      withValue,
      totalValue,
      totalRevenue,
      totalCost,
      forecastMargin: totalValue - totalCost,
    };
  }, [report.projects, withBudget]);

  const chartSelected = useMemo(() => {
    if (chartCtrl.sort === 'name') {
      const sorted = [...withBudget].sort((a, b) => {
        const cmp = (a.projectName || '').localeCompare(
          b.projectName || '',
          undefined,
          { sensitivity: 'base' },
        );
        return chartCtrl.order === 'top' ? cmp : -cmp;
      });
      const rows = sorted.slice(0, chartCtrl.limit);
      return { rows, total: withBudget.length };
    }
    return selectChartRows(withBudget, {
      order: chartCtrl.order,
      limit: chartCtrl.limit,
      metric: (p) => budgetChartMetric(chartCtrl.sort, p),
    });
  }, [withBudget, chartCtrl]);

  const chartData = useMemo(
    () =>
      chartSelected.rows.map((p) => {
        const full = p.projectName || 'Project';
        const name = full.length > 22 ? `${full.slice(0, 21)}…` : full;
        return {
          name,
          fullName: full,
          'Budget burn %': Number(p.budgetBurnPct ?? 0),
          'Timeline %': Number(p.timelineElapsedPct ?? 0),
        };
      }),
    [chartSelected.rows],
  );

  const commercialCols = commercial ? 5 : 0;
  const colSpan = 8 + commercialCols + 1;

  if (report.projects.length === 0) {
    return (
      <p className="text-sm text-slate">No projects in scope for this range.</p>
    );
  }

  const signalHint =
    kpis.onTrack + kpis.watch + kpis.overrunning > 0
      ? `${kpis.onTrack} on track · ${kpis.watch} watch · ${kpis.overrunning} overrunning`
      : 'Needs start/end dates and a budget';

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-2">
        <p className="text-sm text-slate">
          Budget burn vs timeline for projects in this range (
          {report.entryStatus} time).
        </p>
        <InfoTip title="Budget burn vs timeline" align="end">
          <p>
            Actual hours use{' '}
            <strong className="font-medium text-ink">{report.entryStatus}</strong>{' '}
            time in the selected date range.
          </p>
          <p>
            Burn % is hours used versus the project budget. Timeline % is how far
            the project has moved from start to end (as of the To date).
          </p>
          <p>
            Watch means spending is ahead of the calendar. Overrunning means
            spending is much further ahead, or the project is already over
            budget.
          </p>
        </InfoTip>
      </div>

      <div className="grid gap-6 rounded-lg border border-border/80 bg-card px-5 py-5 sm:grid-cols-2 sm:px-7 sm:py-7 lg:grid-cols-4">
        <Stat label="Projects" value={String(kpis.total)} hint="In this range" />
        <Stat
          label="With hour budget"
          value={String(kpis.withBudget)}
          hint="Budget hours set"
        />
        {commercial ? (
          <>
            <Stat
              label="Project value"
              value={
                kpis.withValue > 0
                  ? formatMoney(String(kpis.totalValue), currency)
                  : '—'
              }
              hint={`${kpis.withValue} with £ budget`}
            />
            <Stat
              label="Forecast margin"
              value={
                kpis.withValue > 0
                  ? formatMoney(String(kpis.forecastMargin), currency)
                  : '—'
              }
              hint="Value − resource cost"
              accent={kpis.withValue > 0 && kpis.forecastMargin < 0}
            />
          </>
        ) : (
          <>
            <div className="relative">
              <Stat
                label="Over budget"
                value={String(kpis.overBudget)}
                hint="Actual exceeds budget"
                accent={kpis.overBudget > 0}
              />
              <div className="absolute right-0 top-0">
                <InfoTip title="Over budget" align="end">
                  <p>
                    How many projects have actual hours above their budget in
                    this range.
                  </p>
                </InfoTip>
              </div>
            </div>
            <div className="relative">
              <Stat
                label="Signals"
                value={String(kpis.onTrack + kpis.watch + kpis.overrunning)}
                hint={signalHint}
              />
              <div className="absolute right-0 top-0">
                <InfoTip title="Burn signals" align="end">
                  <p>
                    Compares hours used (burn %) with how far the project
                    calendar has progressed (timeline %).
                  </p>
                  <p>
                    <strong className="font-medium text-ink">On track</strong> —
                    spending stays in line with time left.{' '}
                    <strong className="font-medium text-ink">Watch</strong> —
                    spending is ahead of the calendar.{' '}
                    <strong className="font-medium text-ink">Overrunning</strong>{' '}
                    — spending is much further ahead, or already over budget.
                  </p>
                </InfoTip>
              </div>
            </div>
          </>
        )}
      </div>

      {commercial ? (
        <div className="grid gap-6 rounded-lg border border-border/80 bg-card px-5 py-5 sm:grid-cols-2 sm:px-7 sm:py-7 lg:grid-cols-4">
          <Stat
            label="Recognised revenue"
            value={formatMoney(String(kpis.totalRevenue), currency)}
            hint={`${report.entryStatus} billable × rates`}
          />
          <Stat
            label="Resource cost"
            value={formatMoney(String(kpis.totalCost), currency)}
            hint={`${report.entryStatus} hours × cost rates`}
          />
          <div className="relative">
            <Stat
              label="Over hour budget"
              value={String(kpis.overBudget)}
              hint="Actual exceeds hours budget"
              accent={kpis.overBudget > 0}
            />
          </div>
          <div className="relative">
            <Stat
              label="Signals"
              value={String(kpis.onTrack + kpis.watch + kpis.overrunning)}
              hint={signalHint}
            />
            <div className="absolute right-0 top-0">
              <InfoTip title="Burn signals" align="end">
                <p>
                  Hour burn % versus timeline % (needs hour budget and
                  start/end dates).
                </p>
              </InfoTip>
            </div>
          </div>
        </div>
      ) : null}

      <section className="rounded-lg border border-border/80 bg-card px-5 py-5 sm:px-6 sm:py-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-ink">
              Budget burn
            </h2>
            <p className="mt-1 text-sm text-slate">
              Projects with a budget — burn % vs timeline %.
            </p>
          </div>
          <ChartControls
            value={chartCtrl}
            onChange={setChartCtrl}
            sortOptions={BUDGET_SORT_OPTIONS}
          />
        </div>
        {chartData.length === 0 ? (
          <p className="mt-8 text-sm text-slate">
            Set budget hours on projects to see burn vs timeline.
          </p>
        ) : (
          <>
            <div className="mt-4 h-72">
              <ResponsiveBar
                data={chartData}
                theme={nivoTheme}
                keys={['Budget burn %', 'Timeline %']}
                indexBy="name"
                layout="horizontal"
                groupMode="grouped"
                margin={{ top: 8, right: 24, bottom: 40, left: 120 }}
                padding={0.28}
                colors={[CHART_COLORS.navy, CHART_COLORS.coral]}
                borderRadius={2}
                enableLabel={false}
                axisBottom={{
                  tickSize: 0,
                  tickPadding: 6,
                  format: (v) => `${v}%`,
                }}
                axisLeft={{
                  tickSize: 0,
                  tickPadding: 8,
                }}
                legends={[
                  {
                    dataFrom: 'keys',
                    anchor: 'bottom',
                    direction: 'row',
                    translateY: 36,
                    itemWidth: 120,
                    itemHeight: 14,
                    symbolSize: 10,
                    symbolShape: 'circle',
                  },
                ]}
                valueFormat={(v) => `${Number(v).toFixed(0)}%`}
                tooltip={({ indexValue, data }) => {
                  const burn = Number(data['Budget burn %'] ?? 0);
                  const timeline = Number(data['Timeline %'] ?? 0);
                  const title =
                    typeof data.fullName === 'string' && data.fullName
                      ? data.fullName
                      : String(indexValue);
                  return (
                    <ChartTooltip
                      title={title}
                      rows={[
                        {
                          label: 'Budget burn',
                          value: `${burn.toFixed(0)}%`,
                        },
                        {
                          label: 'Timeline',
                          value: `${timeline.toFixed(0)}%`,
                        },
                      ]}
                    />
                  );
                }}
              />
            </div>
            <ChartFootnote
              order={chartCtrl.order}
              shown={chartData.length}
              total={chartSelected.total}
              tableId="budget-projects-table"
            />
          </>
        )}
      </section>

      <section
        id="budget-projects-table"
        className="scroll-mt-4 rounded-lg border border-border/80 bg-card px-5 py-5 sm:px-6 sm:py-6"
      >
        <h2 className="text-base font-semibold tracking-tight text-ink">
          Projects
        </h2>
        <p className="mt-1 text-sm text-slate">
          {commercial
            ? 'Hours burn plus commercial value, revenue, cost, and forecast margin.'
            : 'Hours, burn, timeline, and delivery signals.'}
        </p>
        <div className="mt-4 overflow-x-auto">
          <table
            className={`w-full table-fixed text-sm ${
              commercial ? 'min-w-[72rem]' : 'min-w-[48rem]'
            }`}
          >
            <thead>
              <tr className="border-b border-border/60 text-xs uppercase tracking-wide text-slate">
                <th className="w-10 px-2 py-2 font-medium" aria-label="Expand" />
                <th className="px-3 py-2 text-left font-medium">Project</th>
                {commercial ? (
                  <>
                    <th className="px-3 py-2 text-right font-medium">Value</th>
                    <th className="px-3 py-2 text-right font-medium">Revenue</th>
                    <th className="px-3 py-2 text-right font-medium">Cost</th>
                    <th className="px-3 py-2 text-right font-medium">
                      Remaining £
                    </th>
                    <th className="px-3 py-2 text-right font-medium">
                      Forecast margin
                    </th>
                  </>
                ) : null}
                <th className="px-3 py-2 text-right font-medium">
                  {commercial ? 'Hours budget' : 'Budget'}
                </th>
                <th className="px-3 py-2 text-right font-medium">Actual</th>
                <th className="px-3 py-2 text-right font-medium">Burn %</th>
                <th className="px-3 py-2 text-right font-medium">Timeline %</th>
                <th className="px-3 py-2 text-left font-medium">
                  <span className="inline-flex items-center gap-1">
                    Signal
                    <InfoTip title="Signal" align="end">
                      <p>
                        On track, Watch, or Overrunning from burn versus timeline
                        (and over budget). Needs budget hours and start/end dates.
                      </p>
                    </InfoTip>
                  </span>
                </th>
                <th className="px-3 py-2 text-right font-medium">
                  {commercial ? 'Hours left' : 'Remaining'}
                </th>
                <th className="px-3 py-2 text-left font-medium">
                  <span className="inline-flex items-center gap-1">
                    Flags
                    <InfoTip title="Flags" align="end">
                      <p>
                        <strong className="font-medium text-ink">
                          Over estimate
                        </strong>{' '}
                        — task estimates add up above the project budget.
                      </p>
                      <p>
                        <strong className="font-medium text-ink">Over budget</strong>{' '}
                        — actual hours exceed budget.
                      </p>
                      <p>
                        <strong className="font-medium text-ink">
                          Under-estimate tasks
                        </strong>{' '}
                        — at least one finished task used less than its estimate.
                      </p>
                    </InfoTip>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {pageRows.map((row) => {
                const signal = signalLabel(row.burnSignal);
                const hasBudget = row.budgetHours != null;
                const rowCurrency = row.currency ?? currency;
                const open = expanded[row.projectId] ?? false;
                const canExpand = row.tasks.length > 0;
                return (
                  <Fragment key={row.projectId}>
                    <tr>
                      <td className="px-2 py-2.5">
                        {canExpand ? (
                          <ExpandToggle
                            open={open}
                            onToggle={() =>
                              setExpanded((prev) => ({
                                ...prev,
                                [row.projectId]: !open,
                              }))
                            }
                          />
                        ) : null}
                      </td>
                      <td className="px-3 py-2.5 text-left">
                        <p className="font-medium text-ink">{row.projectName}</p>
                        <p className="text-xs text-slate">
                          {[
                            row.projectCode,
                            row.startDate
                              ? formatDisplayDate(row.startDate)
                              : null,
                            row.endDate ? formatDisplayDate(row.endDate) : null,
                          ]
                            .filter(Boolean)
                            .join(' · ') || 'No dates'}
                        </p>
                      </td>
                      {commercial ? (
                        <>
                          <td className="px-3 py-2.5 text-right tabular-nums text-ink">
                            {fmtMoneyCell(row.budgetValue, rowCurrency)}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-ink">
                            {fmtMoneyCell(row.recognisedRevenue, rowCurrency)}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-ink">
                            {fmtMoneyCell(row.resourceCost, rowCurrency)}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-slate">
                            {fmtMoneyCell(row.remainingBudgetValue, rowCurrency)}
                          </td>
                          <td
                            className={`px-3 py-2.5 text-right tabular-nums ${
                              row.forecastMargin != null &&
                              Number(row.forecastMargin) < 0
                                ? 'font-medium text-coral'
                                : 'text-ink'
                            }`}
                          >
                            {fmtMoneyCell(row.forecastMargin, rowCurrency)}
                          </td>
                        </>
                      ) : null}
                      <td className="px-3 py-2.5 text-right tabular-nums text-ink">
                        {fmtHours(row.budgetHours)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right tabular-nums ${
                          row.overBudgetActual
                            ? 'font-medium text-coral'
                            : 'text-ink'
                        }`}
                      >
                        {fmtHours(row.actualHours)}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate">
                        {hasBudget ? fmtPct(row.budgetBurnPct) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate">
                        {hasBudget ? fmtPct(row.timelineElapsedPct) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-left">
                        {hasBudget &&
                        row.burnSignal &&
                        row.burnSignal !== 'unknown' ? (
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${signal.className}`}
                          >
                            {signal.text}
                          </span>
                        ) : (
                          <span className="text-slate">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate">
                        {fmtHours(row.remainingBudgetHours)}
                      </td>
                      <td className="px-3 py-2.5 text-left text-slate">
                        {rowFlags(row)}
                      </td>
                    </tr>
                    <ExpandDetailRow colSpan={colSpan} open={open && canExpand}>
                      <p className="mb-2 text-xs font-medium uppercase tracking-wide text-slate">
                        Tasks
                      </p>
                      <table className="w-full min-w-[28rem] text-sm">
                        <thead>
                          <tr className="border-b border-border/50 text-xs uppercase tracking-wide text-slate">
                            <th className="py-1.5 pr-3 text-left font-medium">
                              Task
                            </th>
                            <th className="py-1.5 pr-3 text-left font-medium">
                              Status
                            </th>
                            <th className="py-1.5 pr-3 text-right font-medium">
                              Estimate
                            </th>
                            <th className="py-1.5 pr-3 text-right font-medium">
                              Actual
                            </th>
                            <th className="py-1.5 text-right font-medium">
                              Variance
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/40">
                          {row.tasks.map((task) => (
                            <tr key={task.taskId}>
                              <td className="py-1.5 pr-3 font-medium text-ink">
                                {task.taskName}
                                {task.underEstimate ? (
                                  <span className="ml-2 text-xs font-normal text-slate">
                                    Under estimate
                                  </span>
                                ) : null}
                              </td>
                              <td className="py-1.5 pr-3 capitalize text-slate">
                                {task.status.replace(/_/g, ' ')}
                              </td>
                              <td className="py-1.5 pr-3 text-right tabular-nums text-slate">
                                {fmtHours(task.estimatedHours)}
                              </td>
                              <td className="py-1.5 pr-3 text-right tabular-nums text-ink">
                                {fmtHours(task.actualHours)}
                              </td>
                              <td className="py-1.5 text-right tabular-nums text-slate">
                                {fmtHours(task.varianceHours)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </ExpandDetailRow>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pagination
          page={page}
          totalPages={totalPages}
          total={total}
          pageSize={pageSize}
          onPageChange={setPage}
        />
      </section>
    </div>
  );
}
