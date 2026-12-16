'use client';

import { useMemo, useState } from 'react';
import { ResponsiveBar } from '@nivo/bar';
import { EmptyState } from '@/components/common/EmptyState';
import { InfoTip } from '@/components/common/InfoTip';
import { Pagination } from '@/components/common/Pagination';
import { ChartFootnote } from '@/components/reports/ChartControls';
import { ChartTooltip } from '@/components/reports/ChartTooltip';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { selectChartRows } from '@/lib/chart-selection';
import { cn } from '@/lib/cn';
import { formatDisplayYearMonth } from '@/lib/date-range';
import { CHART_COLORS, nivoTheme } from '@/lib/nivo-theme';
import { useClientPagination } from '@/lib/use-client-pagination';
import {
  countUtilRanges,
  utilRange,
  UTIL_RANGE_ORDER,
  type UtilRange,
} from '@/lib/utilisation-ranges';
import type {
  Member,
  UtilisationPersonRow,
  UtilisationReportResponse,
} from '@/types/api';

type UtilisationPanelProps = {
  report: UtilisationReportResponse;
  /** Members with departments — for department filter and dept util averages. */
  members?: Member[];
};

type ChartMode = 'people' | 'departments';

type SortKey = 'name' | 'tracked' | 'available' | 'util';
type SortDir = 'asc' | 'desc';

type DeptAvgRow = {
  id: string;
  label: string;
  utilisationPct: number;
};

const RANGE_META: Record<
  UtilRange,
  { label: string; color: string }
> = {
  under50: { label: 'Under 50%', color: CHART_COLORS.slate },
  '50to80': { label: '50–80%', color: CHART_COLORS.warning },
  '80to100': { label: '80–100%', color: CHART_COLORS.success },
  over100: { label: 'Over 100%', color: CHART_COLORS.coral },
  noCapacity: { label: 'No capacity', color: CHART_COLORS.navy },
};

function memberDepartments(m: Member): { id: string; name: string }[] {
  if (m.departments && m.departments.length > 0) return m.departments;
  if (m.department) {
    return [{ id: `legacy-${m.department}`, name: m.department }];
  }
  return [];
}

function trackedNumber(row: UtilisationPersonRow): number {
  const n = Number(row.trackedHours);
  return Number.isFinite(n) ? n : 0;
}

function personLabel(row: UtilisationPersonRow): string {
  return row.userName || row.userEmail || 'Person';
}

/**
 * Utilisation sheet: approved tracked ÷ (planned − leave×8).
 * Spread + top/bottom charts for large teams; table is search/filter/paginated.
 */
export function UtilisationPanel({
  report,
  members = [],
}: UtilisationPanelProps) {
  const missingCapacity =
    report.missingCapacity === true || report.plannedHours == null;

  const [selectedRange, setSelectedRange] = useState<UtilRange | null>(null);
  const [chartMode, setChartMode] = useState<ChartMode>('people');
  const [search, setSearch] = useState('');
  const [departmentId, setDepartmentId] = useState('all');
  const [sortKey, setSortKey] = useState<SortKey>('util');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  const membersByUserId = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) map.set(m.userId, m);
    return map;
  }, [members]);

  const departmentOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const m of members) {
      for (const d of memberDepartments(m)) {
        if (!byId.has(d.id)) byId.set(d.id, d.name);
      }
    }
    return [...byId.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [members]);

  const spreadData = useMemo(() => {
    if (missingCapacity) return [];
    const counts = countUtilRanges(report.people);
    return UTIL_RANGE_ORDER.map((id) => ({
      id,
      range: RANGE_META[id].label,
      People: counts[id],
      color: RANGE_META[id].color,
    }));
  }, [missingCapacity, report.people]);

  const utilByUserId = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of report.people) {
      if (p.utilisationPct != null && Number.isFinite(p.utilisationPct)) {
        map.set(p.userId, p.utilisationPct);
      }
    }
    return map;
  }, [report.people]);

  const departmentAvgs = useMemo((): DeptAvgRow[] => {
    const buckets = new Map<
      string,
      { label: string; sum: number; count: number }
    >();
    for (const m of members) {
      const pct = utilByUserId.get(m.userId);
      if (pct == null) continue;
      for (const d of memberDepartments(m)) {
        const cur = buckets.get(d.id) ?? {
          label: d.name,
          sum: 0,
          count: 0,
        };
        cur.sum += pct;
        cur.count += 1;
        buckets.set(d.id, cur);
      }
    }
    return [...buckets.entries()].map(([id, b]) => ({
      id,
      label: b.label,
      utilisationPct: b.count > 0 ? b.sum / b.count : 0,
    }));
  }, [members, utilByUserId]);

  const topPeople = useMemo(
    () =>
      selectChartRows(report.people, {
        order: 'top',
        limit: 7,
        metric: (p) => p.utilisationPct,
      }),
    [report.people],
  );

  const bottomPeople = useMemo(
    () =>
      selectChartRows(report.people, {
        order: 'bottom',
        limit: 7,
        metric: (p) => p.utilisationPct,
      }),
    [report.people],
  );

  const topDepartments = useMemo(
    () =>
      selectChartRows(departmentAvgs, {
        order: 'top',
        limit: 7,
        metric: (d) => d.utilisationPct,
      }),
    [departmentAvgs],
  );

  const bottomDepartments = useMemo(
    () =>
      selectChartRows(departmentAvgs, {
        order: 'bottom',
        limit: 7,
        metric: (d) => d.utilisationPct,
      }),
    [departmentAvgs],
  );

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    return report.people.filter((p) => {
      if (selectedRange != null && utilRange(p.utilisationPct) !== selectedRange) {
        return false;
      }
      if (q) {
        const name = (p.userName ?? '').toLowerCase();
        const email = p.userEmail.toLowerCase();
        if (!name.includes(q) && !email.includes(q)) return false;
      }
      if (departmentId !== 'all') {
        const m = membersByUserId.get(p.userId);
        if (!m) return false;
        const depts = memberDepartments(m);
        if (!depts.some((d) => d.id === departmentId)) return false;
      }
      return true;
    });
  }, [
    report.people,
    search,
    selectedRange,
    departmentId,
    membersByUserId,
  ]);

  const sortedPeople = useMemo(() => {
    const rows = [...filteredPeople];
    const dir = sortDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'name') {
        cmp = personLabel(a).localeCompare(personLabel(b));
      } else if (sortKey === 'tracked') {
        cmp = trackedNumber(a) - trackedNumber(b);
      } else if (sortKey === 'available') {
        cmp = a.availableHours - b.availableHours;
      } else {
        const au = a.utilisationPct;
        const bu = b.utilisationPct;
        if (au == null && bu == null) cmp = 0;
        else if (au == null) return 1;
        else if (bu == null) return -1;
        else cmp = au - bu;
      }
      if (cmp !== 0) return cmp * dir;
      return personLabel(a).localeCompare(personLabel(b));
    });
    return rows;
  }, [filteredPeople, sortKey, sortDir]);

  const resetKey = `${report.yearMonth}|${search}|${departmentId}|${selectedRange ?? ''}|${sortKey}|${sortDir}|${sortedPeople.length}`;
  const { page, setPage, pageRows, total, totalPages, pageSize } =
    useClientPagination(sortedPeople, { pageSize: 25, resetKey });

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'name' ? 'asc' : 'desc');
    }
  }

  function sortIndicator(key: SortKey) {
    if (sortKey !== key) return null;
    return (
      <span className="ml-1 text-coral" aria-hidden>
        {sortDir === 'asc' ? '↑' : '↓'}
      </span>
    );
  }

  function personBars(
    selected: ReturnType<typeof selectChartRows<UtilisationPersonRow>>,
  ) {
    return selected.rows.map((p) => {
      const full = personLabel(p);
      return {
        name: full.slice(0, 18),
        fullName: full,
        'Util %': Number((p.utilisationPct ?? 0).toFixed(1)),
      };
    });
  }

  function deptBars(
    selected: ReturnType<typeof selectChartRows<DeptAvgRow>>,
  ) {
    return selected.rows.map((d) => ({
      name: d.label.slice(0, 18),
      fullName: d.label,
      'Util %': Number(d.utilisationPct.toFixed(1)),
    }));
  }

  const topChart =
    chartMode === 'people'
      ? { bars: personBars(topPeople), total: topPeople.total, order: 'top' as const }
      : {
          bars: deptBars(topDepartments),
          total: topDepartments.total,
          order: 'top' as const,
        };

  const bottomChart =
    chartMode === 'people'
      ? {
          bars: personBars(bottomPeople),
          total: bottomPeople.total,
          order: 'bottom' as const,
        }
      : {
          bars: deptBars(bottomDepartments),
          total: bottomDepartments.total,
          order: 'bottom' as const,
        };

  if (missingCapacity) {
    return (
      <EmptyState
        title="Set monthly capacity"
        description={`Add planned hours for ${formatDisplayYearMonth(report.yearMonth)} in Settings → Organisation before viewing utilisation.`}
      />
    );
  }

  return (
    <section className="space-y-6 rounded-lg border border-border/80 bg-card px-5 py-5 sm:px-6 sm:py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold tracking-tight text-ink">
            Utilisation
          </h2>
          <InfoTip title="Utilisation">
            <p>
              Available hours = planned hours − leave days × 8. Utilisation =
              approved tracked hours ÷ available × 100.
            </p>
            <p>
              Planned hours are set in Settings for the month. Leave days are
              entered on Team. Department, person, and manager narrow who
              appears. Client or project only changes tracked hours (planned
              and leave stay full-month).
            </p>
          </InfoTip>
        </div>
        <p className="text-sm text-slate">
          {formatDisplayYearMonth(report.yearMonth)} · planned{' '}
          {report.plannedHours}h
        </p>
      </div>

      {report.people.length === 0 ? (
        <p className="text-sm text-slate">No active people in scope.</p>
      ) : (
        <>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-ink">Spread</h3>
                <p className="mt-0.5 text-xs text-slate">
                  People counted by utilisation band — click a bar to filter
                  the table
                </p>
              </div>
              {selectedRange ? (
                <button
                  type="button"
                  onClick={() => setSelectedRange(null)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border/80 bg-paper px-2.5 py-1 text-xs font-medium text-navy transition-colors hover:border-coral/40 hover:text-coral"
                >
                  <span
                    className="h-2 w-2 rounded-sm"
                    style={{ backgroundColor: RANGE_META[selectedRange].color }}
                  />
                  {RANGE_META[selectedRange].label}
                  <span aria-hidden className="text-slate">
                    ×
                  </span>
                </button>
              ) : null}
            </div>
            <div className="mt-2 h-56">
              <ResponsiveBar
                data={spreadData}
                theme={nivoTheme}
                keys={['People']}
                indexBy="range"
                margin={{ top: 12, right: 16, bottom: 40, left: 40 }}
                padding={0.35}
                colors={({ data }) =>
                  selectedRange && data.id !== selectedRange
                    ? `${String(data.color)}66`
                    : String(data.color)
                }
                borderRadius={2}
                enableLabel={false}
                axisBottom={{ tickSize: 0, tickPadding: 8 }}
                axisLeft={{
                  tickSize: 0,
                  tickPadding: 6,
                  format: (v) => String(Math.round(Number(v))),
                }}
                onClick={(bar) => {
                  const id = String(bar.data.id) as UtilRange;
                  setSelectedRange((prev) => (prev === id ? null : id));
                }}
                tooltip={({ indexValue, value, data }) => (
                  <ChartTooltip
                    title={String(indexValue)}
                    color={String(data.color)}
                    rows={[
                      { label: 'People', value: String(value) },
                    ]}
                  />
                )}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">
              {chartMode === 'people' ? 'People' : 'Departments'} by utilisation
            </h3>
            <div className="inline-flex rounded-md border border-border/80 bg-paper p-0.5 text-xs">
              {(
                [
                  ['people', 'People'],
                  ['departments', 'Departments'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setChartMode(value)}
                  className={cn(
                    'rounded px-2.5 py-1 transition-colors',
                    chartMode === value
                      ? 'bg-card font-medium text-navy shadow-sm'
                      : 'text-slate hover:text-navy',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {(
              [
                { title: 'Top 7', chart: topChart, color: CHART_COLORS.coral },
                {
                  title: 'Bottom 7',
                  chart: bottomChart,
                  color: CHART_COLORS.navy,
                },
              ] as const
            ).map(({ title, chart, color }) => (
              <div
                key={title}
                className="rounded-lg border border-border/80 bg-card px-4 py-4"
              >
                <h4 className="text-sm font-semibold text-ink">{title}</h4>
                <div className="mt-2 h-56">
                  {chart.bars.length === 0 ? (
                    <p className="pt-16 text-center text-sm text-slate">
                      No utilisation data
                    </p>
                  ) : (
                    <ResponsiveBar
                      data={chart.bars}
                      theme={nivoTheme}
                      keys={['Util %']}
                      indexBy="name"
                      layout="horizontal"
                      margin={{ top: 4, right: 24, bottom: 24, left: 96 }}
                      padding={0.28}
                      colors={[color]}
                      borderRadius={2}
                      enableLabel={false}
                      axisBottom={{
                        tickSize: 0,
                        format: (v) => `${v}%`,
                      }}
                      axisLeft={{ tickSize: 0 }}
                      tooltip={({ indexValue, value, data }) => (
                        <ChartTooltip
                          title={String(data.fullName ?? indexValue)}
                          color={color}
                          rows={[
                            {
                              label: 'Utilisation',
                              value: `${Number(value).toFixed(0)}%`,
                            },
                          ]}
                        />
                      )}
                    />
                  )}
                </div>
                <ChartFootnote
                  order={chart.order}
                  shown={chart.bars.length}
                  total={chart.total}
                  tableId="utilisation-people-table"
                />
              </div>
            ))}
          </div>

          <div id="utilisation-people-table" className="space-y-3">
            <div className="flex flex-wrap items-end gap-3">
              <label className="min-w-[12rem] flex-1 space-y-1">
                <span className="text-xs font-medium text-slate">Search</span>
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Name or email"
                  aria-label="Search people by name or email"
                />
              </label>
              <label className="w-full max-w-xs space-y-1 sm:w-56">
                <span className="text-xs font-medium text-slate">
                  Department
                </span>
                <Select
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                  aria-label="Filter by department"
                >
                  <option value="all">All departments</option>
                  {departmentOptions.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              </label>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-navy/15 text-xs uppercase tracking-wide text-slate">
                    <th className="py-2 pr-3 font-medium">
                      <button
                        type="button"
                        className="inline-flex items-center hover:text-navy"
                        onClick={() => toggleSort('name')}
                      >
                        Resource
                        {sortIndicator('name')}
                      </button>
                    </th>
                    <th className="py-2 pr-3 font-medium tabular-nums">Hours</th>
                    <th className="py-2 pr-3 font-medium tabular-nums">Leave</th>
                    <th className="py-2 pr-3 font-medium tabular-nums">
                      Leave hours
                    </th>
                    <th className="py-2 pr-3 font-medium tabular-nums">
                      <button
                        type="button"
                        className="inline-flex items-center hover:text-navy"
                        onClick={() => toggleSort('available')}
                      >
                        Total
                        {sortIndicator('available')}
                      </button>
                    </th>
                    <th className="py-2 pr-3 font-medium tabular-nums">
                      <button
                        type="button"
                        className="inline-flex items-center hover:text-navy"
                        onClick={() => toggleSort('tracked')}
                      >
                        Time tracked
                        {sortIndicator('tracked')}
                      </button>
                    </th>
                    <th className="py-2 font-medium tabular-nums">
                      <button
                        type="button"
                        className="inline-flex items-center hover:text-navy"
                        onClick={() => toggleSort('util')}
                      >
                        Util %
                        {sortIndicator('util')}
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-8 text-center text-sm text-slate"
                      >
                        No people match these filters.
                      </td>
                    </tr>
                  ) : (
                    pageRows.map((row) => (
                      <tr key={row.userId} className="border-b border-navy/10">
                        <td className="py-2.5 pr-3">
                          <p className="font-medium text-navy">
                            {row.userName || row.userEmail}
                          </p>
                          {row.userName ? (
                            <p className="text-xs text-slate">{row.userEmail}</p>
                          ) : null}
                        </td>
                        <td className="py-2.5 pr-3 tabular-nums text-navy">
                          {row.plannedHours}
                        </td>
                        <td className="py-2.5 pr-3 tabular-nums text-navy">
                          {row.leaveDays}
                        </td>
                        <td className="py-2.5 pr-3 tabular-nums text-slate">
                          {row.leaveHours}
                        </td>
                        <td className="py-2.5 pr-3 tabular-nums text-navy">
                          {row.availableHours}
                        </td>
                        <td className="py-2.5 pr-3 tabular-nums text-navy">
                          {row.trackedHours}
                        </td>
                        <td
                          className={`py-2.5 tabular-nums font-medium ${
                            (row.utilisationPct ?? 0) > 100
                              ? 'text-coral'
                              : 'text-navy'
                          }`}
                        >
                          {row.utilisationPct != null
                            ? `${row.utilisationPct}%`
                            : '—'}
                        </td>
                      </tr>
                    ))
                  )}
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
          </div>
        </>
      )}
    </section>
  );
}
