'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '@/lib/api-client';
import { formatDisplayDate } from '@/lib/date-range';
import { formatHoursMinutes } from '@/lib/format-duration';
import { formatMoney } from '@/lib/format-money';
import { getErrorMessage } from '@/lib/get-error-message';
import type { CrTicketDetailResponse } from '@/types/api';

type CrDetailPanelProps = {
  ticketId: string;
  dateFrom: string;
  dateTo: string;
  querySuffix?: string;
};

/**
 * Lazy-loaded expand panel for a Change Request report row.
 */
const BY_PERSON_PREVIEW = 15;

export function CrDetailPanel({
  ticketId,
  dateFrom,
  dateTo,
  querySuffix = '',
}: CrDetailPanelProps) {
  const [data, setData] = useState<CrTicketDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAllPeople, setShowAllPeople] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setData(null);
    setShowAllPeople(false);
    const qs = new URLSearchParams({ dateFrom, dateTo });
    if (querySuffix) {
      const extra = new URLSearchParams(querySuffix.replace(/^\?/, ''));
      extra.forEach((v, k) => {
        if (!qs.has(k)) qs.set(k, v);
      });
    }
    void api<CrTicketDetailResponse>(
      `/reports/cr/${ticketId}?${qs.toString()}`,
      { signal: controller.signal },
    )
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(getErrorMessage(err, 'Could not load CR details'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [ticketId, dateFrom, dateTo, querySuffix]);

  if (loading) {
    return <p className="text-sm text-slate">Loading CR details…</p>;
  }
  if (error) {
    return <p className="text-sm text-danger">{error}</p>;
  }
  if (!data) {
    return <p className="text-sm text-slate">No details available.</p>;
  }

  const money = data.commercial;
  const visiblePeople = showAllPeople
    ? data.byPerson
    : data.byPerson.slice(0, BY_PERSON_PREVIEW);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-navy">
            {data.title || data.reference}
          </p>
          {data.description ? (
            <p className="mt-1 max-w-3xl whitespace-pre-wrap text-sm text-slate">
              {data.description}
            </p>
          ) : (
            <p className="mt-1 text-sm text-slate">No description.</p>
          )}
        </div>
        <Link
          href={`/tickets/${encodeURIComponent(data.reference)}`}
          className="text-sm font-medium text-coral hover:underline"
        >
          Open ticket
        </Link>
      </div>

      <div className="grid gap-3 rounded-md border border-border/60 bg-card px-3 py-3 sm:grid-cols-2 lg:grid-cols-4">
        <DateField label="Opened" value={data.openedAt} />
        <DateField label="Due" value={data.dueAt} />
        <DateField label="Resolved" value={data.resolvedAt} />
        <DateField label="Closed" value={data.closedAt} />
      </div>

      {money ? (
        <div className="grid gap-3 rounded-md border border-border/60 bg-card px-3 py-3 sm:grid-cols-4">
          <MoneyField
            label="Value"
            amount={data.crValue}
            currency={data.currency}
          />
          <MoneyField
            label="Cost"
            amount={data.cost}
            currency={data.currency}
          />
          <MoneyField
            label="Margin"
            amount={data.marginVsValue}
            currency={data.currency}
          />
          <div>
            <p className="text-[11px] uppercase tracking-wide text-slate">
              Margin %
            </p>
            <p className="text-sm tabular-nums text-navy">
              {data.marginPct != null ? `${data.marginPct}%` : '—'}
            </p>
          </div>
        </div>
      ) : null}

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate">
          Hours by person
        </h4>
        {data.byPerson.length === 0 ? (
          <p className="mt-2 text-sm text-slate">No approved time in range.</p>
        ) : (
          <>
            <div className="mt-2 overflow-x-auto rounded-md border border-border/70 bg-card shadow-sm">
              <table className="w-full min-w-[20rem] text-left text-sm">
                <thead>
                  <tr className="border-b border-border/60 bg-card text-[11px] uppercase tracking-wide text-slate">
                    <th className="px-3 py-2 font-medium">Person</th>
                    <th className="px-3 py-2 font-medium text-right">Hours</th>
                    {money ? (
                      <th className="px-3 py-2 font-medium text-right">Cost</th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {visiblePeople.map((p) => (
                    <tr
                      key={p.userId}
                      className="border-b border-border/40 bg-card last:border-b-0"
                    >
                      <td className="px-3 py-2 text-navy">{p.label}</td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {formatHoursMinutes(p.approvedMinutes)}
                      </td>
                      {money ? (
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                          {p.cost != null
                            ? formatMoney(p.cost, data.currency)
                            : '—'}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!showAllPeople && data.byPerson.length > BY_PERSON_PREVIEW ? (
              <button
                type="button"
                className="mt-2 text-sm font-medium text-coral hover:underline"
                onClick={() => setShowAllPeople(true)}
              >
                Show all ({data.byPerson.length})
              </button>
            ) : null}
          </>
        )}
      </div>

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate">
          Recent time lines
        </h4>
        {data.recentLines.length === 0 ? (
          <p className="mt-2 text-sm text-slate">No lines in range.</p>
        ) : (
          <div className="mt-2 overflow-x-auto rounded-md border border-border/70 bg-card shadow-sm">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead>
                <tr className="border-b border-border/60 bg-card text-[11px] uppercase tracking-wide text-slate">
                  <th className="px-3 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Person</th>
                  <th className="px-3 py-2 font-medium">Description</th>
                  <th className="px-3 py-2 font-medium text-right">Hours</th>
                </tr>
              </thead>
              <tbody>
                {data.recentLines.map((line) => (
                  <tr
                    key={line.id}
                    className="border-b border-border/40 bg-card last:border-b-0"
                  >
                    <td className="px-3 py-2 tabular-nums text-slate">
                      {formatDisplayDate(line.date)}
                    </td>
                    <td className="px-3 py-2 text-navy">{line.personName}</td>
                    <td className="px-3 py-2 text-slate">
                      {line.description || '—'}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatHoursMinutes(line.minutes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function DateField({
  label,
  value,
}: {
  label: string;
  value: string | null;
}) {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-slate">{label}</p>
      <p className="text-sm tabular-nums text-navy">
        {value ? formatDisplayDate(value) : '—'}
      </p>
    </div>
  );
}

function MoneyField({
  label,
  amount,
  currency,
}: {
  label: string;
  amount: string | null;
  currency: string | null;
}) {
  return (
    <div>
      <p className="text-[11px] uppercase tracking-wide text-slate">{label}</p>
      <p className="whitespace-nowrap text-sm tabular-nums text-navy">
        {amount != null ? formatMoney(amount, currency) : '—'}
      </p>
    </div>
  );
}
