'use client';

import { useEffect, useMemo, useState } from 'react';

type UseClientPaginationOptions = {
  pageSize?: number;
  /** When this changes (e.g. filter key), page resets to 1. */
  resetKey?: string | number;
};

/**
 * Client-side pagination for report tables.
 * Totals/charts keep the full row set; only the table page is sliced.
 */
export function useClientPagination<T>(
  rows: T[],
  options: UseClientPaginationOptions = {},
) {
  const pageSize = options.pageSize ?? 25;
  const resetKey = options.resetKey;
  const [page, setPage] = useState(1);
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize) || 1);

  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pageRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return rows.slice(start, start + pageSize);
  }, [rows, page, pageSize]);

  return {
    page,
    setPage,
    pageRows,
    total,
    totalPages,
    pageSize,
  };
}
