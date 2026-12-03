'use client';

import { useMemo } from 'react';
import { ResponsiveBar } from '@nivo/bar';
import { Stat } from '@/app/(app)/dashboard/Stat';
import { InfoTip } from '@/components/common/InfoTip';
import { formatDisplayDate } from '@/lib/date-range';
import { formatMoney } from '@/lib/format-money';
import { CHART_COLORS, nivoTheme } from '@/lib/nivo-theme';
import type { BudgetReportResponse, BudgetReportProjectRow } from '@/types/api';

type BudgetReportPanelProps = {
  report: BudgetReportResponse;
};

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

/**
 * Budget burn vs timeline — Summary-style KPIs, horizontal chart, aligned table.
 * Commercial roles also see project value, revenue, cost, remaining £, forecast margin.
 */
export function BudgetReportPanel({ report }: BudgetReportPanelProps) {
  const commercial = report.commercial === true;
  const currency =
    report.projects.find((p) => p.currency)?.currency ?? 'GBP';

  const withBudget = useMemo(
    () => report.projects.filter((p) => p.budgetHours != null),
    [report.projects],
  );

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

  const chartData = useMemo(
    () =>
      withBudget.slice(0, 12).map((p) => ({
        name: (p.projectName || 'Project').slice(0, 22),
        'Budget burn %': Number(p.budgetBurnPct ?? 0),
        'Timeline %': Number(p.timelineElapsedPct ?? 0),
      })),
    [withBudget],
  );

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
        <h2 className="text-base font-semibold tracking-tight text-ink">
          Budget burn
        </h2>
        <p className="mt-1 text-sm text-slate">
          Projects with a budget — burn % vs timeline % (top 12).
        </p>
        {chartData.length === 0 ? (
          <p className="mt-8 text-sm text-slate">
            Set budget hours on projects to see burn vs timeline.
          </p>
        ) : (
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
              tooltip={({ id, indexValue, data }) => {
                const burn = Number(data['Budget burn %'] ?? 0);
                const timeline = Number(data['Timeline %'] ?? 0);
                const active = String(id);
                return (
                  <div className="min-w-[12rem] rounded-lg border border-border bg-white px-3 py-2.5 text-sm shadow-[0_4px_16px_rgba(20,20,43,0.12)]">
                    <div className="font-semibold text-navy">{indexValue}</div>
                    <dl className="mt-2 space-y-1 text-xs">
                      <div className="flex justify-between gap-6">
                        <dt
                          className={
                            active === 'Budget burn %'
                              ? 'font-medium text-navy'
                              : 'text-slate'
                          }
                        >
                          Budget burn
                        </dt>
                        <dd className="tabular-nums text-ink">
                          {burn.toFixed(0)}%
                        </dd>
                      </div>
                      <div className="flex justify-between gap-6">
                        <dt
                          className={
                            active === 'Timeline %'
                              ? 'font-medium text-coral'
                              : 'text-slate'
                          }
                        >
                          Timeline
                        </dt>
                        <dd className="tabular-nums text-ink">
                          {timeline.toFixed(0)}%
                        </dd>
                      </div>
                    </dl>
                  </div>
                );
              }}
            />
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border/80 bg-card px-5 py-5 sm:px-6 sm:py-6">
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
              {report.projects.map((row) => {
                const signal = signalLabel(row.burnSignal);
                const hasBudget = row.budgetHours != null;
                const rowCurrency = row.currency ?? currency;
                return (
                  <tr key={row.projectId}>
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
                      {hasBudget && row.burnSignal && row.burnSignal !== 'unknown' ? (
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
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
