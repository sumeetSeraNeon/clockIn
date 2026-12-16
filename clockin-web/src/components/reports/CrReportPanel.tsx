'use client';

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { ResponsiveBar } from '@nivo/bar';
import { ResponsivePie } from '@nivo/pie';
import { Stat } from '@/app/(app)/dashboard/Stat';
import { InfoTip } from '@/components/common/InfoTip';
import {
  ExpandDetailRow,
  ExpandToggle,
} from '@/components/common/ExpandableRow';
import { Pagination } from '@/components/common/Pagination';
import {
  ChartControls,
  ChartFootnote,
  defaultChartControls,
  type ChartControlsValue,
} from '@/components/reports/ChartControls';
import { ChartTooltip } from '@/components/reports/ChartTooltip';
import { CrDetailPanel } from '@/components/reports/CrDetailPanel';
import { selectChartRows } from '@/lib/chart-selection';
import { formatHoursMinutes } from '@/lib/format-duration';
import { formatMoney } from '@/lib/format-money';
import { CHART_COLORS, CHART_PALETTE, nivoTheme } from '@/lib/nivo-theme';
import { useClientPagination } from '@/lib/use-client-pagination';
import {
  CR_APPROVAL_STATUS_LABELS,
  type CrApprovalStatus,
  type CrReportResponse,
  type CrReportTicketRow,
} from '@/types/api';

type CrReportPanelProps = {
  report: CrReportResponse;
};

const AGING_LABELS: Record<string, string> = {
  '0_30': '0–30 days',
  '31_60': '31–60 days',
  '61_90': '61–90 days',
  '90_plus': '90+ days',
};

const PROFIT_SORT_OPTIONS = [
  { value: 'hours', label: 'Hours' },
  { value: 'revenue', label: 'Revenue' },
  { value: 'cost', label: 'Cost' },
  { value: 'margin', label: 'Margin' },
];

function approvalLabel(status: string) {
  return (
    CR_APPROVAL_STATUS_LABELS[status as CrApprovalStatus] ??
    status.replace(/_/g, ' ')
  );
}

function marginSignal(row: CrReportTicketRow): {
  text: string;
  className: string;
} {
  if (row.crValue == null || row.cost == null) {
    return { text: '—', className: 'bg-muted text-slate' };
  }
  const value = Number(row.crValue);
  const cost = Number(row.cost);
  if (!Number.isFinite(value) || !Number.isFinite(cost)) {
    return { text: '—', className: 'bg-muted text-slate' };
  }
  if (cost > value) {
    return { text: 'Overrun', className: 'bg-coral/15 text-coral' };
  }
  if (value > 0 && cost / value >= 0.85) {
    return { text: 'Thin', className: 'bg-amber-100 text-amber-800' };
  }
  return { text: 'Healthy', className: 'bg-success/10 text-success' };
}

function profitMetric(
  sort: string,
  row: { approvedMinutes: number; revenue: string | null; cost: string | null; margin: string | null },
): number | null {
  if (sort === 'revenue') {
    return row.revenue != null ? Number(row.revenue) : null;
  }
  if (sort === 'cost') {
    return row.cost != null ? Number(row.cost) : null;
  }
  if (sort === 'margin') {
    return row.margin != null ? Number(row.margin) : null;
  }
  return row.approvedMinutes;
}

/**
 * Change Request dashboard — value KPIs, aging, rate profit, sold value vs cost.
 */
export function CrReportPanel({ report }: CrReportPanelProps) {
  const commercial = report.commercial === true;
  const currency = report.currency;
  const { kpis } = report;
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const [scrollPortWidth, setScrollPortWidth] = useState(0);
  const [personCtrl, setPersonCtrl] = useState<ChartControlsValue>(() =>
    defaultChartControls(commercial ? 'margin' : 'hours'),
  );
  const [deptCtrl, setDeptCtrl] = useState<ChartControlsValue>(() =>
    defaultChartControls(commercial ? 'margin' : 'hours'),
  );

  useEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return;
    const sync = () => setScrollPortWidth(el.clientWidth);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const resetKey = `${report.dateFrom}|${report.dateTo}|${report.tickets.length}`;
  const { page, setPage, pageRows, total, totalPages, pageSize } =
    useClientPagination(report.tickets, { pageSize: 25, resetKey });

  const approvalTotal = useMemo(
    () => report.byApproval.reduce((s, a) => s + a.count, 0),
    [report.byApproval],
  );

  const approvalPie = useMemo(
    () =>
      report.byApproval
        .filter((s) => s.count > 0)
        .map((s, i) => ({
          id: approvalLabel(s.status),
          label: approvalLabel(s.status),
          value: s.count,
          money: s.value,
          color: CHART_PALETTE[i % CHART_PALETTE.length],
        })),
    [report.byApproval],
  );

  const agingBars = useMemo(
    () =>
      report.aging.map((a) => ({
        bucket: AGING_LABELS[a.bucket] ?? a.bucket,
        Open: a.count,
        valueLabel: a.value ?? '',
        topRefsCsv: (a.topRefs ?? []).join('|'),
      })),
    [report.aging],
  );

  const personSelected = useMemo(() => {
    const selected = selectChartRows(report.byPerson, {
      order: personCtrl.order,
      limit: personCtrl.limit,
      metric: (p) => profitMetric(personCtrl.sort, p),
    });
    return {
      ...selected,
      bars: selected.rows.map((p) => ({
        name: p.label.slice(0, 22),
        fullName: p.label,
        Revenue: Number(p.revenue ?? 0),
        Cost: Number(p.cost ?? 0),
        Hours: Number((p.approvedMinutes / 60).toFixed(2)),
      })),
    };
  }, [report.byPerson, personCtrl]);

  const deptSelected = useMemo(() => {
    const selected = selectChartRows(report.byDepartment, {
      order: deptCtrl.order,
      limit: deptCtrl.limit,
      metric: (d) => profitMetric(deptCtrl.sort, d),
    });
    return {
      ...selected,
      bars: selected.rows.map((d) => ({
        name: d.label.slice(0, 22),
        fullName: d.label,
        Revenue: Number(d.revenue ?? 0),
        Cost: Number(d.cost ?? 0),
        Hours: Number((d.approvedMinutes / 60).toFixed(2)),
      })),
    };
  }, [report.byDepartment, deptCtrl]);

  const sortOptions = commercial
    ? PROFIT_SORT_OPTIONS
    : [{ value: 'hours', label: 'Hours' }];

  const kpiMoney = (amount: string | null, count: number) => {
    if (commercial && amount != null) {
      return formatMoney(amount, currency);
    }
    return String(count);
  };

  const commercialCols = commercial ? 4 : 0;
  const colSpan = 6 + commercialCols + 1;

  if (
    kpis.openedInRangeCount === 0 &&
    report.tickets.length === 0 &&
    report.aging.every((a) => a.count === 0)
  ) {
    return (
      <p className="text-sm text-slate">
        No Change Requests match these filters for the selected range.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-2">
        <p className="text-sm text-slate">
          CR value, aging, and approved hours for the range.
        </p>
        <InfoTip title="How the CR dashboard works" align="end">
          <p>
            Value cards count Change Requests opened in the date range.
          </p>
          <p>
            Aging is for CRs still open, whatever day they were opened.
          </p>
          <p>
            Hours and profit use approved time on those CRs in the range.
            Filtering by person only changes the hours side.
          </p>
        </InfoTip>
      </div>

      {report.mixedCurrencies ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          Mixed currencies in this set — totals may mix codes; see per-CR
          currency where shown.
        </p>
      ) : null}

      <div className="grid gap-6 rounded-lg border border-border/80 bg-card px-5 py-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <Stat
          label={commercial ? 'Total CR value' : 'CRs opened'}
          value={kpiMoney(kpis.totalValue, kpis.totalCount)}
          hint={`${kpis.openedInRangeCount} opened in range`}
          accent
        />
        <Stat
          label={commercial ? 'Pending value' : 'Pending'}
          value={kpiMoney(kpis.pendingValue, kpis.pendingCount)}
          hint={`${kpis.pendingCount} tickets`}
        />
        <Stat
          label={commercial ? 'On hold value' : 'On hold'}
          value={kpiMoney(kpis.holdValue, kpis.holdCount)}
          hint={`${kpis.holdCount} tickets`}
        />
        <Stat
          label={commercial ? 'In delivery value' : 'In delivery'}
          value={kpiMoney(kpis.inDeliveryValue, kpis.inDeliveryCount)}
          hint={`${kpis.inDeliveryCount} tickets`}
        />
        <Stat
          label={commercial ? 'Rejected value' : 'Rejected'}
          value={kpiMoney(kpis.rejectedValue, kpis.rejectedCount)}
          hint={`${kpis.rejectedCount} tickets`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-border/80 bg-card px-4 py-4">
          <h3 className="text-sm font-semibold text-ink">Approval mix</h3>
          <p className="mt-0.5 text-xs text-slate">
            Opened in range by CR approval status
          </p>
          <div className="mt-2 h-64">
            {approvalPie.length === 0 ? (
              <p className="pt-16 text-center text-sm text-slate">No CRs</p>
            ) : (
              <ResponsivePie
                data={approvalPie}
                theme={nivoTheme}
                colors={{ datum: 'data.color' }}
                margin={{ top: 16, right: 16, bottom: 40, left: 16 }}
                innerRadius={0.55}
                padAngle={1.5}
                cornerRadius={3}
                enableArcLabels={false}
                arcLinkLabelsSkipAngle={12}
                arcLinkLabelsTextColor={CHART_COLORS.slate}
                arcLinkLabelsThickness={1}
                arcLinkLabelsColor={{ from: 'color' }}
                tooltip={({ datum }) => {
                  const money = (datum.data as { money?: string | null }).money;
                  return (
                    <ChartTooltip
                      title={datum.label}
                      color={String(datum.color)}
                      rows={[
                        { label: 'Count', value: String(datum.value) },
                        {
                          label: 'Share',
                          value: `${Math.round(
                            (Number(datum.value) / Math.max(1, approvalTotal)) *
                              100,
                          )}%`,
                        },
                        ...(commercial && money
                          ? [
                              {
                                label: 'Value',
                                value: formatMoney(String(money), currency),
                              },
                            ]
                          : []),
                      ]}
                    />
                  );
                }}
              />
            )}
          </div>
        </div>

        <div className="rounded-lg border border-border/80 bg-card px-4 py-4">
          <h3 className="text-sm font-semibold text-ink">Open CR aging</h3>
          <p className="mt-0.5 text-xs text-slate">
            Still-open Change Requests by age
          </p>
          <div className="mt-2 h-64">
            {agingBars.every((b) => b.Open === 0) ? (
              <p className="pt-16 text-center text-sm text-slate">
                No open CRs
              </p>
            ) : (
              <ResponsiveBar
                data={agingBars}
                theme={nivoTheme}
                keys={['Open']}
                indexBy="bucket"
                margin={{ top: 8, right: 16, bottom: 40, left: 48 }}
                padding={0.35}
                colors={[CHART_COLORS.navy]}
                axisBottom={{ tickSize: 0 }}
                axisLeft={{ tickSize: 0 }}
                enableLabel
                labelSkipHeight={12}
                labelTextColor="#fff"
                tooltip={({ indexValue, value, data }) => {
                  const topRefs = String(data.topRefsCsv || '')
                    .split('|')
                    .filter(Boolean);
                  return (
                    <ChartTooltip
                      title={String(indexValue)}
                      rows={[
                        { label: 'Open CRs', value: String(value) },
                        ...(commercial && data.valueLabel
                          ? [
                              {
                                label: 'Value',
                                value: formatMoney(
                                  String(data.valueLabel),
                                  currency,
                                ),
                              },
                            ]
                          : []),
                      ]}
                    >
                      {topRefs.length > 0 ? (
                        <ul className="mt-2 space-y-0.5 border-t border-border/60 pt-2 text-xs text-slate">
                          {topRefs.map((ref) => (
                            <li key={ref} className="font-medium text-navy">
                              {ref}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </ChartTooltip>
                  );
                }}
              />
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-border/80 bg-card px-4 py-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink">
                {commercial ? 'Person profitability' : 'Hours by person'}
              </h3>
              <p className="mt-0.5 text-xs text-slate">
                Approved time on CRs in range
              </p>
            </div>
            <ChartControls
              value={personCtrl}
              onChange={setPersonCtrl}
              sortOptions={sortOptions}
            />
          </div>
          <div className="mt-2 h-72">
            {personSelected.bars.length === 0 ? (
              <p className="pt-20 text-center text-sm text-slate">
                No approved CR time
              </p>
            ) : (
              <ResponsiveBar
                data={personSelected.bars}
                theme={nivoTheme}
                keys={commercial ? ['Revenue', 'Cost'] : ['Hours']}
                indexBy="name"
                layout="horizontal"
                groupMode="grouped"
                margin={{ top: 8, right: 24, bottom: 32, left: 100 }}
                padding={0.25}
                colors={
                  commercial
                    ? [CHART_COLORS.coral, CHART_COLORS.navy]
                    : [CHART_COLORS.coral]
                }
                axisBottom={{ tickSize: 0 }}
                axisLeft={{ tickSize: 0 }}
                enableLabel={false}
                tooltip={({ id, indexValue, data }) => {
                  const key = String(id) as 'Revenue' | 'Cost' | 'Hours';
                  const raw = data[key] ?? 0;
                  return (
                    <ChartTooltip
                      title={String(data.fullName ?? indexValue)}
                      rows={[
                        {
                          label: key,
                          value:
                            commercial && key !== 'Hours'
                              ? formatMoney(String(raw), currency)
                              : String(raw),
                        },
                      ]}
                    />
                  );
                }}
                legends={
                  commercial
                    ? [
                        {
                          dataFrom: 'keys',
                          anchor: 'bottom',
                          direction: 'row',
                          translateY: 28,
                          itemWidth: 80,
                          itemHeight: 14,
                          symbolSize: 8,
                        },
                      ]
                    : undefined
                }
              />
            )}
          </div>
          <ChartFootnote
            order={personCtrl.order}
            shown={personSelected.bars.length}
            total={personSelected.total}
            tableId="cr-tickets-table"
          />
        </div>

        <div className="rounded-lg border border-border/80 bg-card px-4 py-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-ink">
                {commercial
                  ? 'Department profitability'
                  : 'Hours by department'}
              </h3>
              <p className="mt-0.5 text-xs text-slate">
                Approved time on CRs in range
              </p>
            </div>
            <ChartControls
              value={deptCtrl}
              onChange={setDeptCtrl}
              sortOptions={sortOptions}
            />
          </div>
          <div className="mt-2 h-72">
            {deptSelected.bars.length === 0 ? (
              <p className="pt-20 text-center text-sm text-slate">
                No approved CR time
              </p>
            ) : (
              <ResponsiveBar
                data={deptSelected.bars}
                theme={nivoTheme}
                keys={commercial ? ['Revenue', 'Cost'] : ['Hours']}
                indexBy="name"
                layout="horizontal"
                groupMode="grouped"
                margin={{ top: 8, right: 24, bottom: 32, left: 100 }}
                padding={0.25}
                colors={
                  commercial
                    ? [CHART_COLORS.success, CHART_COLORS.navy]
                    : [CHART_COLORS.navy]
                }
                axisBottom={{ tickSize: 0 }}
                axisLeft={{ tickSize: 0 }}
                enableLabel={false}
                tooltip={({ id, indexValue, data }) => {
                  const key = String(id) as 'Revenue' | 'Cost' | 'Hours';
                  const raw = data[key] ?? 0;
                  return (
                    <ChartTooltip
                      title={String(data.fullName ?? indexValue)}
                      rows={[
                        {
                          label: key,
                          value:
                            commercial && key !== 'Hours'
                              ? formatMoney(String(raw), currency)
                              : String(raw),
                        },
                      ]}
                    />
                  );
                }}
                legends={
                  commercial
                    ? [
                        {
                          dataFrom: 'keys',
                          anchor: 'bottom',
                          direction: 'row',
                          translateY: 28,
                          itemWidth: 80,
                          itemHeight: 14,
                          symbolSize: 8,
                        },
                      ]
                    : undefined
                }
              />
            )}
          </div>
          <ChartFootnote
            order={deptCtrl.order}
            shown={deptSelected.bars.length}
            total={deptSelected.total}
            tableId="cr-tickets-table"
          />
        </div>
      </div>

      <div
        id="cr-tickets-table"
        ref={tableScrollRef}
        className="overflow-x-auto rounded-lg border border-border/80 bg-card"
      >
        <div className="border-b border-border/60 px-4 py-3">
          <h3 className="text-sm font-semibold text-ink">
            Change Requests
          </h3>
          <p className="text-xs text-slate">
            Opened in range or with approved time in range
            {commercial ? ' — sold value vs cost of hours' : ''}
          </p>
        </div>
        {report.tickets.length === 0 ? (
          <p className="px-4 py-6 text-sm text-slate">No CR rows to show.</p>
        ) : (
          <>
            <table className="w-full min-w-[56rem] text-left text-sm">
              <thead>
                <tr className="border-b border-border/60 text-[11px] uppercase tracking-wide text-slate">
                  <th className="w-10 px-2 py-2.5 font-semibold" aria-label="Expand" />
                  <th className="px-4 py-2.5 font-semibold">CR</th>
                  <th className="px-3 py-2.5 font-semibold">Client / Project</th>
                  <th className="px-3 py-2.5 font-semibold">Approval</th>
                  <th className="px-3 py-2.5 font-semibold">Status</th>
                  <th className="px-3 py-2.5 font-semibold tabular-nums">Age</th>
                  <th className="px-3 py-2.5 font-semibold tabular-nums">Hours</th>
                  {commercial ? (
                    <>
                      <th className="px-3 py-2.5 font-semibold tabular-nums">
                        Value
                      </th>
                      <th className="px-3 py-2.5 font-semibold tabular-nums">
                        Cost
                      </th>
                      <th className="px-3 py-2.5 font-semibold tabular-nums">
                        Margin
                      </th>
                      <th className="px-3 py-2.5 font-semibold">Signal</th>
                    </>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => {
                  const signal = marginSignal(row);
                  const open = expanded[row.id] ?? false;
                  return (
                    <Fragment key={row.id}>
                      <tr className="border-b border-border/40">
                        <td className="px-2 py-2.5">
                          <ExpandToggle
                            open={open}
                            onToggle={() =>
                              setExpanded((prev) => ({
                                ...prev,
                                [row.id]: !open,
                              }))
                            }
                          />
                        </td>
                        <td className="px-4 py-2.5">
                          <Link
                            href={`/tickets/${encodeURIComponent(row.reference)}`}
                            className="font-semibold text-coral hover:underline"
                          >
                            {row.reference}
                          </Link>
                          {row.title ? (
                            <p className="mt-0.5 max-w-[14rem] truncate text-xs text-slate">
                              {row.title}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5 text-slate">
                          <p className="text-ink">{row.clientName}</p>
                          <p className="text-xs">{row.projectName}</p>
                        </td>
                        <td className="px-3 py-2.5">
                          {approvalLabel(row.crApprovalStatus)}
                        </td>
                        <td className="px-3 py-2.5 capitalize text-slate">
                          {row.ticketStatus.replace(/_/g, ' ')}
                        </td>
                        <td className="px-3 py-2.5 tabular-nums text-slate">
                          {row.ageDays === 0 ? 'Today' : `${row.ageDays}d`}
                        </td>
                        <td className="px-3 py-2.5 tabular-nums text-ink">
                          {formatHoursMinutes(row.approvedMinutes)}
                        </td>
                        {commercial ? (
                          <>
                            <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                              {row.crValue != null
                                ? formatMoney(
                                    row.crValue,
                                    row.crValueCurrency ?? currency,
                                  )
                                : '—'}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                              {row.cost != null
                                ? formatMoney(row.cost, currency)
                                : '—'}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                              {row.marginVsValue != null
                                ? formatMoney(row.marginVsValue, currency)
                                : '—'}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              {signal.text === '—' ? (
                                <span className="text-slate">—</span>
                              ) : (
                                <span
                                  className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${signal.className}`}
                                >
                                  {signal.text}
                                </span>
                              )}
                            </td>
                          </>
                        ) : null}
                      </tr>
                      <ExpandDetailRow
                        colSpan={colSpan}
                        open={open}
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
                          <div className="px-4 py-2 pl-12">
                            <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-coral">
                              Details for {row.reference}
                            </p>
                            <CrDetailPanel
                              ticketId={row.id}
                              dateFrom={report.dateFrom}
                              dateTo={report.dateTo}
                            />
                          </div>
                        </div>
                      </ExpandDetailRow>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
            <div className="px-4 pb-4">
              <Pagination
                page={page}
                totalPages={totalPages}
                total={total}
                pageSize={pageSize}
                onPageChange={setPage}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
