'use client';

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ResponsivePie } from '@nivo/pie';
import { SliceDetailPanel } from '@/components/approvals/SliceDetailPanel';
import {
  ExpandDetailRow,
  ExpandToggle,
} from '@/components/common/ExpandableRow';
import { InfoTip } from '@/components/common/InfoTip';
import { Pagination } from '@/components/common/Pagination';
import { ChartTooltip } from '@/components/reports/ChartTooltip';
import {
  formatDisplayDate,
  formatDisplayDateRange,
} from '@/lib/date-range';
import { formatHoursMinutes } from '@/lib/format-duration';
import { CHART_COLORS, nivoTheme } from '@/lib/nivo-theme';
import { useClientPagination } from '@/lib/use-client-pagination';
import type { ApprovalsReportResponse } from '@/types/api';

type ApprovalsReportPanelProps = {
  report: ApprovalsReportResponse;
};

function statusLabel(status: string) {
  if (status === 'submitted') return 'Waiting';
  return status.replace(/_/g, ' ');
}

function daysBetween(from: string | null, to: string | null): number | null {
  if (!from) return null;
  const start = new Date(from);
  const end = to ? new Date(to) : new Date();
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const ms = end.getTime() - start.getTime();
  return Math.max(0, Math.round(ms / (1000 * 60 * 60 * 24)));
}

function formatDate(iso: string | null) {
  if (!iso) return '—';
  return formatDisplayDate(iso);
}

function agingBucket(days: number | null): string {
  if (days == null) return 'unknown';
  if (days <= 2) return '0–2 days';
  if (days <= 7) return '3–7 days';
  return '8+ days';
}

export function ApprovalsReportPanel({ report }: ApprovalsReportPanelProps) {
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

  const resetKey = `${report.dateFrom}|${report.dateTo}|${report.status}|${report.slices.length}`;
  const { page, setPage, pageRows, total, totalPages, pageSize } =
    useClientPagination(report.slices, { pageSize: 25, resetKey });

  const funnelData = useMemo(
    () =>
      [
        {
          id: 'Waiting',
          label: 'Waiting',
          value: report.counts.submitted,
          color: CHART_COLORS.warning,
        },
        {
          id: 'Approved',
          label: 'Approved',
          value: report.counts.approved,
          color: CHART_COLORS.success,
        },
        {
          id: 'Rejected',
          label: 'Rejected',
          value: report.counts.rejected,
          color: CHART_COLORS.coral,
        },
      ].filter((d) => d.value > 0),
    [report.counts],
  );

  const aging = useMemo(() => {
    const buckets = { '0–2 days': 0, '3–7 days': 0, '8+ days': 0, unknown: 0 };
    for (const row of report.slices) {
      if (row.status !== 'submitted') continue;
      const d = daysBetween(row.submittedAt, null);
      buckets[agingBucket(d) as keyof typeof buckets] += 1;
    }
    return buckets;
  }, [report.slices]);

  const waitingCount = report.counts.submitted;
  const colSpan = 12;

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-border/80 bg-card px-5 py-5">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-ink">Pipeline</h2>
            <InfoTip title="Approvals pipeline">
              <p>
                How many timesheet items are waiting, approved, or rejected in
                this range.
              </p>
            </InfoTip>
          </div>
          {funnelData.length === 0 ? (
            <p className="mt-8 text-sm text-slate">No slices in this range.</p>
          ) : (
            <div className="mt-2 h-52">
              <ResponsivePie
                data={funnelData}
                theme={nivoTheme}
                colors={{ datum: 'data.color' }}
                margin={{ top: 12, right: 12, bottom: 12, left: 12 }}
                innerRadius={0.55}
                padAngle={2}
                cornerRadius={3}
                enableArcLinkLabels={false}
                arcLabelsSkipAngle={16}
                arcLabelsTextColor="#ffffff"
                tooltip={({ datum }) => (
                  <ChartTooltip
                    title={datum.label}
                    color={String(datum.color)}
                    rows={[
                      { label: 'Count', value: String(datum.value) },
                      {
                        label: 'Share',
                        value: `${Math.round(
                          (Number(datum.value) /
                            Math.max(1, report.counts.total)) *
                            100,
                        )}%`,
                      },
                    ]}
                  />
                )}
              />
            </div>
          )}
          <div className="mt-2 flex flex-wrap gap-4 text-sm">
            <div>
              <p className="text-xs uppercase tracking-wide text-slate">
                Waiting
              </p>
              <p className="tabular-nums text-lg font-semibold text-navy">
                {report.counts.submitted}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-wide text-slate">
                Approved
              </p>
              <p className="tabular-nums text-lg font-semibold text-navy">
                {report.counts.approved}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-wide text-slate">
                Rejected
              </p>
              <p className="tabular-nums text-lg font-semibold text-navy">
                {report.counts.rejected}
              </p>
            </div>
          </div>
        </section>

        <section className="rounded-lg border border-border/80 bg-card px-5 py-5">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-ink">
              Waiting backlog age
            </h2>
            <InfoTip title="Backlog age">
              <p>
                How long waiting items have sat since they were submitted.
              </p>
            </InfoTip>
          </div>
          <p className="mt-1 text-sm text-slate">
            {waitingCount} slice{waitingCount === 1 ? '' : 's'} still waiting
          </p>
          <ul className="mt-6 space-y-3">
            {(
              [
                ['0–2 days', aging['0–2 days']],
                ['3–7 days', aging['3–7 days']],
                ['8+ days', aging['8+ days']],
              ] as const
            ).map(([label, count]) => (
              <li
                key={label}
                className="flex items-center justify-between text-sm"
              >
                <span className="text-slate">{label}</span>
                <span className="font-medium tabular-nums text-navy">
                  {count}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {report.slices.length === 0 ? (
        <p className="text-sm text-slate">No approval slices in this range.</p>
      ) : (
        <div id="approvals-report-table">
          <div ref={tableScrollRef} className="overflow-x-auto">
            <table className="w-full min-w-[1100px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-navy/15 text-xs uppercase tracking-wide text-slate">
                  <th className="w-10 py-2 pr-1 font-medium" aria-label="Expand" />
                  <th className="py-2 pr-3 font-medium">Member</th>
                  <th className="py-2 pr-3 font-medium">Client</th>
                  <th className="py-2 pr-3 font-medium">Project</th>
                  <th className="py-2 pr-3 font-medium">Manager</th>
                  <th className="py-2 pr-3 font-medium">Period</th>
                  <th className="py-2 pr-3 font-medium text-right">Hours</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 pr-3 font-medium">Submitted</th>
                  <th className="py-2 pr-3 font-medium">Decided</th>
                  <th className="py-2 pr-3 font-medium">Decided by</th>
                  <th className="min-w-[9rem] py-2 pl-2 font-medium">
                    Days / Reason
                  </th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => {
                  const waiting =
                    row.status === 'submitted'
                      ? daysBetween(row.submittedAt, null)
                      : null;
                  const turnaround =
                    row.status !== 'submitted'
                      ? daysBetween(row.submittedAt, row.decidedAt)
                      : null;
                  const days = waiting ?? turnaround;
                  const open = expanded[row.sliceId] ?? false;
                  return (
                    <Fragment key={row.sliceId}>
                      <tr className="border-b border-navy/10 align-top">
                        <td className="py-3 pr-1">
                          <ExpandToggle
                            open={open}
                            onToggle={() =>
                              setExpanded((prev) => ({
                                ...prev,
                                [row.sliceId]: !open,
                              }))
                            }
                          />
                        </td>
                        <td className="py-3 pr-3">
                          <p className="font-medium text-navy">
                            {row.memberName}
                          </p>
                          <p className="text-xs text-slate">
                            {row.memberEmail}
                          </p>
                        </td>
                        <td className="py-3 pr-3 text-slate">
                          {row.clientName ?? '—'}
                        </td>
                        <td className="py-3 pr-3 text-navy">
                          {row.projectName}
                        </td>
                        <td className="py-3 pr-3 text-slate">
                          {row.managerName ?? '—'}
                        </td>
                        <td className="py-3 pr-3 tabular-nums text-slate">
                          {row.periodStart && row.periodEnd
                            ? formatDisplayDateRange(
                                row.periodStart,
                                row.periodEnd,
                              )
                            : '—'}
                        </td>
                        <td className="py-3 pr-3 text-right tabular-nums text-navy">
                          {formatHoursMinutes(row.durationMinutes ?? 0)}
                        </td>
                        <td className="py-3 pr-3 capitalize text-navy">
                          {statusLabel(row.status)}
                        </td>
                        <td className="py-3 pr-3 tabular-nums text-slate">
                          {formatDate(row.submittedAt)}
                        </td>
                        <td className="py-3 pr-3 tabular-nums text-slate">
                          {formatDate(row.decidedAt)}
                        </td>
                        <td className="py-3 pr-3 text-slate">
                          {row.decidedByName ?? '—'}
                        </td>
                        <td className="py-3 pl-2 text-navy">
                          <p className="whitespace-nowrap tabular-nums">
                            {days != null
                              ? row.status === 'submitted'
                                ? `${days}d waiting`
                                : `${days}d turnaround`
                              : '—'}
                          </p>
                          {row.reason ? (
                            <p
                              className="mt-1 max-w-[14rem] truncate text-xs text-slate"
                              title={row.reason}
                            >
                              {row.reason}
                            </p>
                          ) : null}
                        </td>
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
                              Details for {row.memberName}
                            </p>
                            <SliceDetailPanel
                              detailPath={`/reports/approvals/${row.sliceId}`}
                            />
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
        </div>
      )}
    </div>
  );
}
