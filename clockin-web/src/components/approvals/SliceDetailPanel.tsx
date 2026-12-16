'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { formatDisplayDate } from '@/lib/date-range';
import { formatHoursMinutes } from '@/lib/format-duration';
import { getErrorMessage } from '@/lib/get-error-message';
import type { SliceDetailResponse } from '@/types/api';

const LINES_PREVIEW = 20;
const HISTORY_PREVIEW = 10;

type SliceDetailPanelProps = {
  /** Absolute API path, e.g. `/timesheets/approvals-log/${id}` or `/reports/approvals/${id}` */
  detailPath: string;
};

/**
 * Lazy-loaded expand panel for an approval slice: lines + decision history.
 */
export function SliceDetailPanel({ detailPath }: SliceDetailPanelProps) {
  const [data, setData] = useState<SliceDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAllLines, setShowAllLines] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setData(null);
    setShowAllLines(false);
    setShowAllHistory(false);
    void api<SliceDetailResponse>(detailPath, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(getErrorMessage(err, 'Could not load details'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [detailPath]);

  if (loading) {
    return <p className="text-sm text-slate">Loading details…</p>;
  }
  if (error) {
    return <p className="text-sm text-danger">{error}</p>;
  }
  if (!data) {
    return <p className="text-sm text-slate">No details available.</p>;
  }

  const visibleLines = showAllLines
    ? data.lines
    : data.lines.slice(0, LINES_PREVIEW);
  const visibleHistory = showAllHistory
    ? data.history
    : data.history.slice(0, HISTORY_PREVIEW);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 rounded-md border border-border/70 bg-card px-3 py-3 shadow-sm sm:grid-cols-3">
        <div>
          <p className="text-[11px] uppercase tracking-wide text-slate">
            Client
          </p>
          <p className="text-sm text-navy">{data.clientName ?? '—'}</p>
        </div>
        <div>
          <p className="text-[11px] uppercase tracking-wide text-slate">
            Project
          </p>
          <p className="text-sm text-navy">{data.projectName}</p>
        </div>
        <div>
          <p className="text-[11px] uppercase tracking-wide text-slate">
            Period
          </p>
          <p className="text-sm tabular-nums text-navy">
            {data.periodStart && data.periodEnd
              ? `${formatDisplayDate(data.periodStart)} – ${formatDisplayDate(data.periodEnd)}`
              : '—'}
          </p>
        </div>
      </div>

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate">
          Time lines
        </h4>
        {data.lines.length === 0 ? (
          <p className="mt-2 text-sm text-slate">No submitted lines.</p>
        ) : (
          <>
            <div className="mt-2 overflow-x-auto rounded-md border border-border/70 bg-card shadow-sm">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead>
                  <tr className="border-b border-border/60 bg-card text-[11px] uppercase tracking-wide text-slate">
                    <th className="px-3 py-2 font-medium">Date</th>
                    <th className="px-3 py-2 font-medium">Task / Ticket</th>
                    <th className="px-3 py-2 font-medium">Description</th>
                    <th className="px-3 py-2 font-medium text-right">Hours</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleLines.map((line) => (
                    <tr
                      key={line.id}
                      className="border-b border-border/40 bg-card last:border-b-0"
                    >
                      <td className="px-3 py-2 tabular-nums text-slate">
                        {formatDisplayDate(line.date)}
                      </td>
                      <td className="px-3 py-2 text-navy">
                        {line.taskName || line.ticketRef || '—'}
                      </td>
                      <td className="px-3 py-2 text-slate">
                        {line.description || '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-navy">
                        {formatHoursMinutes(line.minutes)}
                      </td>
                      <td className="px-3 py-2 capitalize text-slate">
                        {line.status}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!showAllLines && data.lines.length > LINES_PREVIEW ? (
              <button
                type="button"
                className="mt-2 text-sm font-medium text-coral hover:underline"
                onClick={() => setShowAllLines(true)}
              >
                Show all ({data.lines.length})
              </button>
            ) : null}
          </>
        )}
      </div>

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate">
          Decision history
        </h4>
        {data.history.length === 0 ? (
          <p className="mt-2 text-sm text-slate">No decisions yet.</p>
        ) : (
          <>
            <ul className="mt-2 space-y-2">
              {visibleHistory.map((h, i) => (
                <li
                  key={`${h.decision}-${h.decidedAt ?? i}`}
                  className="rounded-md border border-border/70 bg-card px-3 py-2 text-sm shadow-sm"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium capitalize text-navy">
                      {h.decision}
                    </span>
                    <span className="tabular-nums text-xs text-slate">
                      {h.decidedAt
                        ? new Date(h.decidedAt).toLocaleString()
                        : '—'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-slate">
                    {h.approverName || 'Unknown approver'}
                  </p>
                  {h.reason ? (
                    <p className="mt-1 text-sm text-ink">{h.reason}</p>
                  ) : null}
                </li>
              ))}
            </ul>
            {!showAllHistory && data.history.length > HISTORY_PREVIEW ? (
              <button
                type="button"
                className="mt-2 text-sm font-medium text-coral hover:underline"
                onClick={() => setShowAllHistory(true)}
              >
                Show all ({data.history.length})
              </button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
