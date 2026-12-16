'use client';

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
        text: 'Needs attention',
        className: 'bg-amber-100 text-amber-800',
      };
    case 'overrunning':
      return {
        text: 'Over budget pace',
        className: 'bg-coral/15 text-coral',
      };
    default:
      return { text: '—', className: 'bg-muted text-slate' };
  }
}

function rowFlagLabels(row: BudgetReportProjectRow): string[] {
  if (row.budgetHours == null && row.budgetValue == null) return ['No budget'];
  return [
    row.overBudgetEstimate ? 'Over estimate' : null,
    row.overBudgetActual ? 'Over budget' : null,
    row.tasks.some((t) => t.underEstimate) ? 'Under-estimate tasks' : null,
  ].filter((x): x is string => Boolean(x));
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
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const [scrollPortWidth, setScrollPortWidth] = useState(0);

  useEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return;
    const sync = () => setScrollPortWidth(el.clientWidth);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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
      ? `${kpis.onTrack} on track · ${kpis.watch} needs attention · ${kpis.overrunning} over budget pace`
      : 'Needs start/end dates and a budget';

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-2">
        <p className="text-sm text-slate">
          Budget burn vs timeline for projects in this range (
          {report.entryStatus} time).
        </p>
        <InfoTip title="How to read this" align="end">
          <p>
            Burn % = share of the hour budget used so far. Timeline % = share of
            the project dates that have passed.
          </p>
          <p>
            If burn is clearly ahead of timeline, the Signal column flags it.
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
                  <p>How many projects have used more hours than their budget.</p>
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
                <InfoTip title="Signals" align="end">
                  <p>
                    Compares hours used to how far the project calendar has got.
                  </p>
                  <p>
                    <strong className="font-medium text-ink">On track</strong> —
                    hours used match the schedule.
                  </p>
                  <p>
                    <strong className="font-medium text-ink">
                      Needs attention
                    </strong>{' '}
                    — hours are being used faster than the schedule (about
                    10–25% ahead).
                  </p>
                  <p>
                    <strong className="font-medium text-ink">
                      Over budget pace
                    </strong>{' '}
                    — hours are much ahead of the schedule, or the hour budget
                    is already exceeded.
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
              <InfoTip title="Signals" align="end">
                <p>
                  Compares hours used to how far the project calendar has got.
                </p>
                <p>
                  <strong className="font-medium text-ink">On track</strong> —
                  hours used match the schedule.
                </p>
                <p>
                  <strong className="font-medium text-ink">
                    Needs attention
                  </strong>{' '}
                  — hours are being used faster than the schedule (about 10–25%
                  ahead).
                </p>
                <p>
                  <strong className="font-medium text-ink">
                    Over budget pace
                  </strong>{' '}
                  — hours are much ahead of the schedule, or the hour budget is
                  already exceeded.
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
        <div ref={tableScrollRef} className="mt-4 overflow-x-auto">
          <table
            className={`w-full text-sm ${
              commercial ? 'min-w-[64rem]' : 'min-w-[44rem]'
            }`}
          >
            <thead>
              <tr className="border-b border-border/60 text-xs uppercase tracking-wide text-slate">
                <th
                  className="sticky left-0 z-10 w-10 bg-card px-2 py-2 font-medium"
                  aria-label="Expand"
                />
                <th className="sticky left-10 z-10 min-w-[16rem] w-[18rem] max-w-[20rem] border-r border-border/60 bg-card px-3 py-2 text-left font-medium">
                  Project
                </th>
                {commercial ? (
                  <>
                    <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                      Value
                    </th>
                    <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                      Revenue
                    </th>
                    <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                      Cost
                    </th>
                    <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                      Remaining £
                    </th>
                    <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                      Forecast margin
                    </th>
                  </>
                ) : null}
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                  {commercial ? 'Hours budget' : 'Budget'}
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                  Actual
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                  Burn %
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                  Timeline %
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-left font-medium">
                  <span className="inline-flex items-center gap-1">
                    Signal
                    <InfoTip title="Signal" align="end">
                      <p>
                        Compares hours used to how far the project calendar has
                        got.
                      </p>
                      <p>
                        <strong className="font-medium text-ink">On track</strong>{' '}
                        — hours used match the schedule.
                      </p>
                      <p>
                        <strong className="font-medium text-ink">
                          Needs attention
                        </strong>{' '}
                        — hours are being used faster than the schedule (about
                        10–25% ahead).
                      </p>
                      <p>
                        <strong className="font-medium text-ink">
                          Over budget pace
                        </strong>{' '}
                        — hours are much ahead of the schedule, or the hour
                        budget is already exceeded.
                      </p>
                    </InfoTip>
                  </span>
                </th>
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">
                  {commercial ? 'Hours left' : 'Remaining'}
                </th>
                <th className="min-w-[9rem] whitespace-nowrap px-3 py-2 text-left font-medium">
                  <span className="inline-flex items-center gap-1">
                    Flags
                    <InfoTip title="Flags" align="end">
                      <p>
                        Extra warnings on the project: no hour budget, estimates
                        higher than budget, hours already over budget, or a
                        finished task used fewer hours than planned.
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
                const flags = rowFlagLabels(row);
                return (
                  <Fragment key={row.projectId}>
                    <tr>
                      <td className="sticky left-0 z-10 bg-card px-2 py-2.5">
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
                      <td className="sticky left-10 z-10 min-w-[16rem] w-[18rem] max-w-[20rem] border-r border-border/60 bg-card px-3 py-2.5 text-left">
                        <p
                          className="truncate font-medium text-ink"
                          title={row.projectName}
                        >
                          {row.projectName}
                        </p>
                        <p className="truncate text-xs text-slate">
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
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink">
                            {fmtMoneyCell(row.budgetValue, rowCurrency)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink">
                            {fmtMoneyCell(row.recognisedRevenue, rowCurrency)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink">
                            {fmtMoneyCell(row.resourceCost, rowCurrency)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate">
                            {fmtMoneyCell(row.remainingBudgetValue, rowCurrency)}
                          </td>
                          <td
                            className={`whitespace-nowrap px-3 py-2.5 text-right tabular-nums ${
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
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink">
                        {fmtHours(row.budgetHours)}
                      </td>
                      <td
                        className={`whitespace-nowrap px-3 py-2.5 text-right tabular-nums ${
                          row.overBudgetActual
                            ? 'font-medium text-coral'
                            : 'text-ink'
                        }`}
                      >
                        {fmtHours(row.actualHours)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate">
                        {hasBudget ? fmtPct(row.budgetBurnPct) : '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate">
                        {hasBudget ? fmtPct(row.timelineElapsedPct) : '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-left">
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
                      <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate">
                        {fmtHours(row.remainingBudgetHours)}
                      </td>
                      <td className="min-w-[9rem] px-3 py-2.5 text-left">
                        {flags.length === 0 ? (
                          <span className="text-slate">—</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {flags.map((flag) => (
                              <span
                                key={flag}
                                className="inline-flex whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-slate"
                              >
                                {flag}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                    <ExpandDetailRow
                      colSpan={colSpan}
                      open={open && canExpand}
                      className="!border-coral/20 !bg-coral-tint"
                      cellClassName="p-0"
                    >
                      <div
                        className="sticky left-0 z-20 box-border border-t border-coral/30 bg-coral-tint"
                        style={
                          scrollPortWidth > 0
                            ? { width: scrollPortWidth }
                            : undefined
                        }
                      >
                        {/* Indent under expand + Project sticky columns */}
                        <div className="pl-[calc(2.5rem+18rem)] pr-3 pt-1.5 pb-2">
                          <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-coral">
                            Tasks for {row.projectName}
                          </p>
                          <div className="overflow-x-auto rounded-md border border-border/70 bg-card shadow-sm">
                            <table className="w-full min-w-[28rem] text-sm">
                              <thead>
                                <tr className="border-b border-border/60 bg-card text-xs uppercase tracking-wide text-slate">
                                  <th className="sticky left-0 z-[1] min-w-[12rem] bg-card py-1 pr-3 pl-2 text-left font-medium">
                                    Task
                                  </th>
                                  <th className="whitespace-nowrap py-1 pr-3 text-left font-medium">
                                    Status
                                  </th>
                                  <th className="whitespace-nowrap py-1 pr-3 text-right font-medium">
                                    Estimate
                                  </th>
                                  <th className="whitespace-nowrap py-1 pr-3 text-right font-medium">
                                    Actual
                                  </th>
                                  <th className="whitespace-nowrap py-1 pr-2 text-right font-medium">
                                    Variance
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-border/40">
                                {row.tasks.map((task) => (
                                  <tr key={task.taskId} className="bg-card">
                                    <td className="sticky left-0 z-[1] min-w-[12rem] bg-card py-1 pr-3 pl-2 font-medium text-ink">
                                      {task.taskName}
                                      {task.underEstimate ? (
                                        <span className="ml-2 text-xs font-normal text-slate">
                                          Under estimate
                                        </span>
                                      ) : null}
                                    </td>
                                    <td className="whitespace-nowrap py-1 pr-3 capitalize text-slate">
                                      {task.status.replace(/_/g, ' ')}
                                    </td>
                                    <td className="whitespace-nowrap py-1 pr-3 text-right tabular-nums text-slate">
                                      {fmtHours(task.estimatedHours)}
                                    </td>
                                    <td className="whitespace-nowrap py-1 pr-3 text-right tabular-nums text-ink">
                                      {fmtHours(task.actualHours)}
                                    </td>
                                    <td className="whitespace-nowrap py-1 text-right tabular-nums text-slate">
                                      {fmtHours(task.varianceHours)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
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
