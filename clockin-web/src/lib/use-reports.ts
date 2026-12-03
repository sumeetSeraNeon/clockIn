'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import type {
  ApprovalsReportResponse,
  BudgetReportResponse,
  CrReportResponse,
  Paginated,
  ReportDetailedLine,
  ReportGroupBy,
  ReportSummaryResponse,
  UtilisationReportResponse,
} from '@/types/api';

export type ReportFiltersState = {
  dateFrom: string;
  dateTo: string;
  groupBy: ReportGroupBy;
  clientIds: string[];
  projectIds: string[];
  userIds: string[];
  departmentIds: string[];
  taskId: string | 'all';
  billable: 'all' | 'true' | 'false';
  /** Budget report: approved | pending | all */
  entryStatus?: 'approved' | 'pending' | 'all';
  /** Approvals report: all | submitted | approved | rejected */
  approvalStatus?: 'all' | 'submitted' | 'approved' | 'rejected';
};

function appendIds(
  params: URLSearchParams,
  key: string,
  ids: string[] | undefined,
) {
  if (!ids?.length) return;
  for (const id of ids) {
    params.append(key, id);
  }
}

function appendCommon(
  params: URLSearchParams,
  filters: ReportFiltersState,
  opts?: { includeTask?: boolean; includeBillable?: boolean },
) {
  params.set('dateFrom', filters.dateFrom);
  params.set('dateTo', filters.dateTo);
  appendIds(params, 'clientIds', filters.clientIds);
  appendIds(params, 'projectIds', filters.projectIds);
  appendIds(params, 'userIds', filters.userIds);
  appendIds(params, 'departmentIds', filters.departmentIds);
  if (opts?.includeTask && filters.taskId !== 'all') {
    params.set('taskId', filters.taskId);
  }
  if (opts?.includeBillable && filters.billable !== 'all') {
    params.set('billable', filters.billable);
  }
}

function idsKey(ids: string[] | undefined): string {
  return (ids ?? []).join(',');
}

export function useReportSummary(filters: ReportFiltersState, enabled: boolean) {
  const [data, setData] = useState<ReportSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        appendCommon(params, filters, { includeTask: true });
        params.set('groupBy', filters.groupBy);
        const result = await api<ReportSummaryResponse>(
          `/reports/summary?${params.toString()}`,
        );
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) {
          setData(null);
          setError(
            err instanceof Error ? err.message : 'Could not load summary.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    filters.dateFrom,
    filters.dateTo,
    filters.groupBy,
    idsKey(filters.clientIds),
    idsKey(filters.projectIds),
    idsKey(filters.userIds),
    idsKey(filters.departmentIds),
    filters.taskId,
    reloadKey,
  ]);

  return { data, loading, error, reload };
}

export function useReportDetailed(
  filters: ReportFiltersState,
  page: number,
  pageSize: number,
  enabled: boolean,
) {
  const [data, setData] = useState<ReportDetailedLine[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
        });
        appendCommon(params, filters, {
          includeTask: true,
          includeBillable: true,
        });
        const result = await api<Paginated<ReportDetailedLine>>(
          `/reports/detailed?${params.toString()}`,
        );
        if (!cancelled) {
          setData(result.data ?? []);
          setTotal(result.pagination?.total ?? 0);
          setTotalPages(result.pagination?.totalPages ?? 0);
        }
      } catch (err) {
        if (!cancelled) {
          setData([]);
          setTotal(0);
          setTotalPages(0);
          setError(
            err instanceof Error ? err.message : 'Could not load detailed report.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    filters.dateFrom,
    filters.dateTo,
    idsKey(filters.clientIds),
    idsKey(filters.projectIds),
    idsKey(filters.userIds),
    idsKey(filters.departmentIds),
    filters.taskId,
    filters.billable,
    page,
    pageSize,
    reloadKey,
  ]);

  return { data, total, totalPages, loading, error, reload };
}

export function useReportBudget(
  filters: ReportFiltersState,
  enabled: boolean,
) {
  const [data, setData] = useState<BudgetReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          dateFrom: filters.dateFrom,
          dateTo: filters.dateTo,
          entryStatus: filters.entryStatus ?? 'approved',
        });
        appendIds(params, 'projectIds', filters.projectIds);
        appendIds(params, 'departmentIds', filters.departmentIds);
        const result = await api<BudgetReportResponse>(
          `/reports/budget?${params.toString()}`,
        );
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) {
          setData(null);
          setError(
            err instanceof Error ? err.message : 'Could not load budget report.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    filters.dateFrom,
    filters.dateTo,
    idsKey(filters.projectIds),
    idsKey(filters.departmentIds),
    filters.entryStatus,
    reloadKey,
  ]);

  return { data, loading, error, reload };
}

export function useReportApprovals(
  filters: ReportFiltersState,
  enabled: boolean,
) {
  const [data, setData] = useState<ApprovalsReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          dateFrom: filters.dateFrom,
          dateTo: filters.dateTo,
          status: filters.approvalStatus ?? 'all',
        });
        appendIds(params, 'projectIds', filters.projectIds);
        appendIds(params, 'userIds', filters.userIds);
        appendIds(params, 'departmentIds', filters.departmentIds);
        const result = await api<ApprovalsReportResponse>(
          `/reports/approvals?${params.toString()}`,
        );
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) {
          setData(null);
          setError(
            err instanceof Error
              ? err.message
              : 'Could not load approvals report.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    filters.dateFrom,
    filters.dateTo,
    idsKey(filters.projectIds),
    idsKey(filters.userIds),
    idsKey(filters.departmentIds),
    filters.approvalStatus,
    reloadKey,
  ]);

  return { data, loading, error, reload };
}

export type UtilisationFiltersState = {
  yearMonth: string;
  departmentId: string | 'all';
  userId: string | 'all';
  managerId: string | 'all';
  clientId: string | 'all';
  projectId: string | 'all';
};

/** Utilisation from GET /reports/utilisation?yearMonth=YYYY-MM */
export function useReportUtilisation(
  filters: UtilisationFiltersState,
  enabled: boolean,
) {
  const [data, setData] = useState<UtilisationReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!enabled || !filters.yearMonth) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        params.set('yearMonth', filters.yearMonth);
        if (filters.departmentId !== 'all') {
          params.set('departmentId', filters.departmentId);
        }
        if (filters.userId !== 'all') params.set('userId', filters.userId);
        if (filters.managerId !== 'all') {
          params.set('managerId', filters.managerId);
        }
        if (filters.clientId !== 'all') params.set('clientId', filters.clientId);
        if (filters.projectId !== 'all') {
          params.set('projectId', filters.projectId);
        }
        const result = await api<UtilisationReportResponse>(
          `/reports/utilisation?${params.toString()}`,
        );
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) {
          setData(null);
          setError(
            err instanceof Error
              ? err.message
              : 'Could not load utilisation report.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    filters.yearMonth,
    filters.departmentId,
    filters.userId,
    filters.managerId,
    filters.clientId,
    filters.projectId,
    reloadKey,
  ]);

  return { data, loading, error, reload };
}

/** Change Request dashboard from GET /reports/cr */
export function useReportCr(filters: ReportFiltersState, enabled: boolean) {
  const [data, setData] = useState<CrReportResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        appendCommon(params, filters);
        const result = await api<CrReportResponse>(
          `/reports/cr?${params.toString()}`,
        );
        if (!cancelled) setData(result);
      } catch (err) {
        if (!cancelled) {
          setData(null);
          setError(
            err instanceof Error
              ? err.message
              : 'Could not load Change Request report.',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    filters.dateFrom,
    filters.dateTo,
    idsKey(filters.clientIds),
    idsKey(filters.projectIds),
    idsKey(filters.userIds),
    idsKey(filters.departmentIds),
    reloadKey,
  ]);

  return { data, loading, error, reload };
}
