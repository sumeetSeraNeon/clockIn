'use client';

import {
  DataTable,
  type DataTableColumn,
} from '@/components/common/DataTable';
import { formatDisplayDate } from '@/lib/date-range';
import { formatHoursMinutes } from '@/lib/format-duration';
import { formatMoney } from '@/lib/format-money';
import { rateScopeLabel } from '@/lib/rate-scope-label';
import type { ReportDetailedLine } from '@/types/api';

type ReportDetailedTableProps = {
  rows: ReportDetailedLine[];
  /** When false, hide revenue/rate columns (PM / no rate:view). */
  commercial?: boolean;
};

export function ReportDetailedTable({
  rows,
  commercial = true,
}: ReportDetailedTableProps) {
  const columns: DataTableColumn<ReportDetailedLine>[] = [
    {
      id: 'date',
      header: 'Date',
      className: 'min-w-[6.5rem] whitespace-nowrap',
      headerClassName: 'min-w-[6.5rem]',
      cell: (row) => (
        <span className="tabular-nums text-slate">
          {formatDisplayDate(String(row.entryDate))}
        </span>
      ),
    },
    {
      id: 'person',
      header: 'Person',
      className: 'min-w-[8rem]',
      headerClassName: 'min-w-[8rem]',
      cell: (row) => (
        <span className="truncate text-ink">
          {row.userName || row.userEmail}
        </span>
      ),
    },
    {
      id: 'client',
      header: 'Client',
      className: 'min-w-[8rem]',
      headerClassName: 'min-w-[8rem]',
      cell: (row) => (
        <span className="truncate text-slate">{row.clientName || '—'}</span>
      ),
    },
    {
      id: 'project',
      header: 'Project',
      className: 'min-w-[8rem]',
      headerClassName: 'min-w-[8rem]',
      cell: (row) => (
        <span className="truncate text-slate">{row.projectName || '—'}</span>
      ),
    },
    {
      id: 'task',
      header: 'Task',
      className: 'min-w-[8rem]',
      headerClassName: 'min-w-[8rem]',
      cell: (row) => (
        <span className="truncate text-slate">{row.taskName || '—'}</span>
      ),
    },
    {
      id: 'duration',
      header: 'Duration',
      className: 'min-w-[5rem] whitespace-nowrap',
      headerClassName: 'min-w-[5rem]',
      cell: (row) => (
        <span className="tabular-nums text-ink">
          {formatHoursMinutes(row.durationMinutes)}
        </span>
      ),
    },
    {
      id: 'billable',
      header: 'Billable',
      className: 'min-w-[4.5rem] whitespace-nowrap',
      headerClassName: 'min-w-[4.5rem]',
      cell: (row) =>
        row.billable ? (
          <span className="text-sm text-success">Yes</span>
        ) : (
          <span className="text-sm text-slate">No</span>
        ),
    },
  ];

  if (commercial) {
    columns.push(
      {
        id: 'revenue',
        header: 'Revenue',
        className: 'min-w-[6.5rem] whitespace-nowrap',
        headerClassName: 'min-w-[6.5rem]',
        cell: (row) => (
          <span className="whitespace-nowrap tabular-nums text-slate">
            {row.unrated ? (
              <span title="No billable rate on this date">Unrated</span>
            ) : (
              formatMoney(row.revenue, row.currency)
            )}
          </span>
        ),
      },
      {
        id: 'rate',
        header: 'Rate',
        className: 'min-w-[7.5rem] whitespace-nowrap',
        headerClassName: 'min-w-[7.5rem]',
        cell: (row) => {
          if (!row.billableRate) {
            return <span className="text-xs text-slate">—</span>;
          }
          const scope = rateScopeLabel(row.rateScope);
          return (
            <span className="block whitespace-nowrap">
              <span className="block tabular-nums text-ink">
                {row.billableRate}/h
              </span>
              {scope ? (
                <span className="block text-xs text-slate">{scope}</span>
              ) : null}
            </span>
          );
        },
      },
    );
  }

  return (
    <DataTable columns={columns} rows={rows} rowKey={(row) => row.id} />
  );
}
