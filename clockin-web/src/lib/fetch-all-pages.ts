import { api } from '@/lib/api-client';
import type { Paginated } from '@/types/api';

const PAGE_SIZE = 100;
const MAX_PAGES = 50;

/**
 * Load every page of a paginated list (API max pageSize is 100).
 * `path` may already include query params.
 */
export async function fetchAllPages<T>(
  path: string,
  params: URLSearchParams = new URLSearchParams(),
): Promise<T[]> {
  const rows: T[] = [];
  let page = 1;
  let totalPages = 1;

  do {
    const next = new URLSearchParams(params);
    next.set('page', String(page));
    next.set('pageSize', String(PAGE_SIZE));
    const sep = path.includes('?') ? '&' : '?';
    const res = await api<Paginated<T>>(`${path}${sep}${next.toString()}`);
    rows.push(...(res.data ?? []));
    totalPages = Math.max(1, res.pagination?.totalPages ?? 1);
    page += 1;
  } while (page <= totalPages && page <= MAX_PAGES);

  return rows;
}
