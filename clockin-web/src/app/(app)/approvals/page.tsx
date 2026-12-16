'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { SliceDetailPanel } from '@/components/approvals/SliceDetailPanel';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { EmptyState } from '@/components/common/EmptyState';
import {
  ExpandDetailRow,
  ExpandToggle,
} from '@/components/common/ExpandableRow';
import { PageHeader } from '@/components/common/PageHeader';
import { Pagination } from '@/components/common/Pagination';
import { SearchField } from '@/components/common/SearchField';
import { ListSkeleton } from '@/components/common/Skeleton';
import { useToast } from '@/components/common/Toast';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { IconChevronDown } from '@/components/ui/icons';
import { api, isAbortError } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import {
  formatDayLineTimeLabel,
  ticketTypeLabel,
} from '@/lib/entry-display';
import {
  formatDisplayDate,
  formatDisplayDateRange,
} from '@/lib/date-range';
import { formatHoursMinutes } from '@/lib/format-duration';
import { getErrorMessage } from '@/lib/get-error-message';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { usePermissions } from '@/lib/use-permissions';
import type {
  ApprovalsLogItem,
  ApprovalsLogResponse,
  Client,
  Member,
  Paginated,
  Project,
  TimesheetDayLine,
  TimesheetPendingItem,
  TimesheetPendingResponse,
  TimesheetTaskBreakdown,
} from '@/types/api';

const APPROVALS_PAGE_SIZE = 15;

/** Matches the API message when a Pending row had nothing left to decide. */
const STALE_ITEM_PREFIX = 'Nothing left to approve';

type RejectTarget =
  | { kind: 'slice'; item: TimesheetPendingItem }
  | { kind: 'line'; sliceId: string; line: TimesheetDayLine }
  | { kind: 'bulk'; sliceIds: string[] };

type ApproveTarget =
  | { kind: 'all'; item: TimesheetPendingItem }
  | { kind: 'line'; sliceId: string; line: TimesheetDayLine }
  | { kind: 'bulk'; sliceIds: string[] };

type MainTab = 'pending' | 'log';
type LogStatusFilter = 'all' | 'submitted' | 'approved' | 'rejected';

const TH =
  'px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55';
const TD = 'px-3 py-3 align-top text-sm';

function formatRange(start: string | null, end: string | null) {
  if (!start || !end) return 'Period unavailable';
  if (
    Number.isNaN(new Date(`${start}T12:00:00`).getTime()) ||
    Number.isNaN(new Date(`${end}T12:00:00`).getTime())
  ) {
    return 'Period unavailable';
  }
  return formatDisplayDateRange(start, end);
}

function formatDay(iso: string) {
  return formatDisplayDate(iso);
}

function formatDateTime(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function statusLabel(status: string) {
  if (status === 'submitted') return 'Submitted';
  if (status === 'approved') return 'Approved';
  if (status === 'rejected') return 'Rejected';
  return status.replace(/_/g, ' ');
}

function isWaitingLine(d: TimesheetDayLine) {
  return (d.status ?? 'submitted') === 'submitted';
}

function pendingLineCount(item: TimesheetPendingItem) {
  return item.projects.reduce(
    (sum, p) =>
      sum +
      p.tasks.reduce(
        (tSum, t) => tSum + t.days.filter(isWaitingLine).length,
        0,
      ),
    0,
  );
}

/** Hours awaiting approval only — drafts/approved must not inflate the total. */
function pendingDurationMinutes(item: TimesheetPendingItem) {
  return item.projects.reduce(
    (sum, p) =>
      sum +
      p.tasks.reduce(
        (tSum, t) =>
          tSum +
          t.days
            .filter(isWaitingLine)
            .reduce((dSum, d) => dSum + d.durationMinutes, 0),
        0,
      ),
    0,
  );
}

/** Tasks that still have waiting lines (flat — row is already one project). */
function waitingTasks(
  item: TimesheetPendingItem,
): Array<TimesheetTaskBreakdown & { waitingDays: TimesheetDayLine[] }> {
  const out: Array<
    TimesheetTaskBreakdown & { waitingDays: TimesheetDayLine[] }
  > = [];
  for (const project of item.projects) {
    for (const task of project.tasks) {
      const waitingDays = task.days.filter(isWaitingLine);
      if (waitingDays.length === 0) continue;
      out.push({ ...task, waitingDays });
    }
  }
  return out;
}

function sliceClientName(item: TimesheetPendingItem): string {
  const top = item.clientName?.trim();
  if (top) return top;
  for (const p of item.projects) {
    const name = p.clientName?.trim();
    if (name) return name;
  }
  return 'No client';
}

function sliceProjectName(item: TimesheetPendingItem): string {
  return (
    item.projectName?.trim() ||
    item.projects[0]?.projectName?.trim() ||
    'No project'
  );
}

/**
 * Approvals — Pending and Log share one flat table surface.
 */
export default function ApprovalsPage() {
  const toast = useToast();
  const { can, scopeFor } = usePermissions();
  const canApprove = can('timesheet', 'approve');
  const approveScope = scopeFor('timesheet', 'approve');
  const isOrgApprover = approveScope === 'all';

  const [tab, setTab] = useState<MainTab>('pending');
  const [data, setData] = useState<TimesheetPendingItem[]>([]);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [pendingTotalPages, setPendingTotalPages] = useState(1);
  const [pendingPage, setPendingPage] = useState(1);
  const [pendingView, setPendingView] = useState<'org' | 'managed' | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actingKey, setActingKey] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<RejectTarget | null>(null);
  const [approveTarget, setApproveTarget] = useState<ApproveTarget | null>(
    null,
  );
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);

  const [logItems, setLogItems] = useState<ApprovalsLogItem[]>([]);
  const [logTotal, setLogTotal] = useState(0);
  const [logTotalPages, setLogTotalPages] = useState(1);
  const [logPage, setLogPage] = useState(1);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);
  const [logStatus, setLogStatus] = useState<LogStatusFilter>('all');
  const [logUserId, setLogUserId] = useState('');
  const [logDateFrom, setLogDateFrom] = useState('');
  const [logDateTo, setLogDateTo] = useState('');
  const [members, setMembers] = useState<Member[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [pendingClientId, setPendingClientId] = useState('all');
  const [pendingProjectId, setPendingProjectId] = useState('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [logExpanded, setLogExpanded] = useState<Record<string, boolean>>({});
  const [pendingQuery, setPendingQuery] = useState('');
  const [logQuery, setLogQuery] = useState('');
  const debouncedPendingQ = useDebouncedValue(pendingQuery.trim());
  const debouncedLogQ = useDebouncedValue(logQuery.trim());

  const reloadPending = useCallback(
    async (signal?: AbortSignal) => {
      if (!canApprove) return;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (debouncedPendingQ) params.set('q', debouncedPendingQ);
        if (pendingClientId !== 'all') params.set('clientId', pendingClientId);
        if (pendingProjectId !== 'all') {
          params.set('projectId', pendingProjectId);
        }
        params.set('page', String(pendingPage));
        params.set('pageSize', String(APPROVALS_PAGE_SIZE));
        const qs = params.toString();
        const res = await api<TimesheetPendingResponse>(
          `/timesheets/pending${qs ? `?${qs}` : ''}`,
          { signal },
        );
        setData(res.data ?? []);
        setPendingTotal(res.total ?? 0);
        setPendingTotalPages(res.totalPages ?? 1);
        setPendingView(res.view ?? null);
        setSelectedIds(new Set());
      } catch (err) {
        if (isAbortError(err)) return;
        setData([]);
        setPendingTotal(0);
        setPendingTotalPages(1);
        setError(getErrorMessage(err, 'Could not load pending approvals'));
      } finally {
        setLoading(false);
      }
    },
    [
      canApprove,
      debouncedPendingQ,
      pendingClientId,
      pendingProjectId,
      pendingPage,
    ],
  );

  const reloadLog = useCallback(
    async (signal?: AbortSignal) => {
      if (!canApprove || !isOrgApprover) return;
      setLogLoading(true);
      setLogError(null);
      try {
        const params = new URLSearchParams();
        if (logStatus !== 'all') params.set('status', logStatus);
        if (logUserId) params.set('userId', logUserId);
        if (logDateFrom) params.set('dateFrom', logDateFrom);
        if (logDateTo) params.set('dateTo', logDateTo);
        if (debouncedLogQ) params.set('q', debouncedLogQ);
        params.set('page', String(logPage));
        params.set('pageSize', String(APPROVALS_PAGE_SIZE));
        const qs = params.toString();
        const res = await api<ApprovalsLogResponse>(
          `/timesheets/approvals-log${qs ? `?${qs}` : ''}`,
          { signal },
        );
        setLogItems(res.data ?? []);
        setLogTotal(res.total ?? 0);
        setLogTotalPages(res.totalPages ?? 1);
      } catch (err) {
        if (isAbortError(err)) return;
        setLogItems([]);
        setLogTotal(0);
        setLogTotalPages(1);
        setLogError(getErrorMessage(err, 'Could not load approvals log'));
      } finally {
        setLogLoading(false);
      }
    },
    [
      canApprove,
      isOrgApprover,
      logStatus,
      logUserId,
      logDateFrom,
      logDateTo,
      debouncedLogQ,
      logPage,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void reloadPending(controller.signal);
    return () => controller.abort();
  }, [reloadPending]);

  useEffect(() => {
    if (tab !== 'log' || !isOrgApprover) return;
    const controller = new AbortController();
    void reloadLog(controller.signal);
    return () => controller.abort();
  }, [tab, isOrgApprover, reloadLog]);

  useEffect(() => {
    if (pendingPage > pendingTotalPages) setPendingPage(pendingTotalPages);
  }, [pendingPage, pendingTotalPages]);

  useEffect(() => {
    if (logPage > logTotalPages) setLogPage(logTotalPages);
  }, [logPage, logTotalPages]);

  useEffect(() => {
    if (!isOrgApprover) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await api<Paginated<Member>>(
          '/members?pageSize=100&status=active',
        );
        if (!cancelled) setMembers(res.data ?? []);
      } catch {
        if (!cancelled) setMembers([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOrgApprover]);

  useEffect(() => {
    if (!canApprove) return;
    let cancelled = false;
    void (async () => {
      try {
        const [clientsRes, projectsRes] = await Promise.all([
          api<Paginated<Client>>('/clients?pageSize=100&status=active'),
          api<Paginated<Project>>('/projects?pageSize=100&status=active'),
        ]);
        if (!cancelled) {
          setClients(clientsRes.data ?? []);
          setProjects(projectsRes.data ?? []);
        }
      } catch {
        if (!cancelled) {
          setClients([]);
          setProjects([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canApprove]);

  const pageDescription = useMemo(() => {
    if (isOrgApprover) {
      return 'Review pending submissions across the organisation, or browse the full approvals log.';
    }
    return 'Review pending time on projects you own. Approve or reject each project submission.';
  }, [isOrgApprover]);

  const hasPendingSearch =
    Boolean(debouncedPendingQ) ||
    pendingClientId !== 'all' ||
    pendingProjectId !== 'all';

  const allVisibleSelected =
    data.length > 0 && data.every((item) => selectedIds.has(item.id));
  const selectedCount = selectedIds.size;

  const filteredProjects = useMemo(() => {
    if (pendingClientId === 'all') return projects;
    return projects.filter((p) => p.clientId === pendingClientId);
  }, [projects, pendingClientId]);
  const hasLogSearch = Boolean(debouncedLogQ);

  useEffect(() => {
    if (data.length === 0) return;
    setExpanded((prev) => {
      const next = { ...prev };
      const firstId = data[0]!.id;
      for (const item of data) {
        if (next[item.id] === undefined) {
          next[item.id] = item.id === firstId;
        }
      }
      return next;
    });
  }, [data]);

  function toggleExpanded(id: string) {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function toggleSelected(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllVisible() {
    setSelectedIds((prev) => {
      if (data.length > 0 && data.every((item) => prev.has(item.id))) {
        return new Set();
      }
      return new Set(data.map((item) => item.id));
    });
  }

  function refreshAfterDecision() {
    void reloadPending().catch((err) => {
      toast.error(getErrorMessage(err, 'Could not refresh approvals'));
    });
    if (tab === 'log') {
      void reloadLog().catch((err) => {
        toast.error(getErrorMessage(err, 'Could not refresh approvals log'));
      });
    }
  }

  /** API cleared a stale row (nothing left to decide) — close dialogs and reload. */
  function handleDecisionError(err: unknown, fallback: string) {
    const message = getErrorMessage(err, fallback);
    toast.error(message);
    if (message.startsWith(STALE_ITEM_PREFIX)) {
      setApproveTarget(null);
      setRejectTarget(null);
      setReason('');
      refreshAfterDecision();
    }
  }

  async function handleApproveAll(item: TimesheetPendingItem) {
    setActingKey(`slice:${item.id}`);
    try {
      await api(`/timesheets/${item.id}/approve`, { method: 'POST' });
      toast.success('Approved');
      setApproveTarget(null);
      setActingKey(null);
      refreshAfterDecision();
    } catch (err) {
      handleDecisionError(err, 'Could not approve');
      setActingKey(null);
    }
  }

  async function handleBulkApprove(sliceIds: string[]) {
    setActingKey('bulk');
    try {
      const res = await api<{
        succeeded: string[];
        failed: Array<{ id: string; message: string }>;
      }>('/timesheets/bulk-decide', {
        method: 'POST',
        body: { action: 'approve', sliceIds },
      });
      const ok = res.succeeded?.length ?? 0;
      const fail = res.failed?.length ?? 0;
      if (ok > 0) toast.success(`Approved ${ok} submission${ok === 1 ? '' : 's'}`);
      if (fail > 0) {
        toast.error(
          `${fail} could not be approved${res.failed?.[0]?.message ? `: ${res.failed[0].message}` : ''}`,
        );
      }
      setApproveTarget(null);
      setActingKey(null);
      refreshAfterDecision();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not approve selected'));
      setActingKey(null);
    }
  }

  async function handleApproveLine(sliceId: string, line: TimesheetDayLine) {
    setActingKey(`line:${line.lineId}`);
    try {
      await api(`/timesheets/${sliceId}/lines/${line.lineId}/approve`, {
        method: 'POST',
      });
      toast.success('Line approved');
      setApproveTarget(null);
      setActingKey(null);
      refreshAfterDecision();
    } catch (err) {
      handleDecisionError(err, 'Could not approve line');
      setActingKey(null);
    }
  }

  async function handleRejectConfirm() {
    if (!rejectTarget) return;
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      toast.error('Enter a rejection reason (at least 3 characters)');
      return;
    }
    setRejecting(true);
    try {
      if (rejectTarget.kind === 'slice') {
        await api(`/timesheets/${rejectTarget.item.id}/reject`, {
          method: 'POST',
          body: { reason: trimmed },
        });
        toast.success('Rejected');
      } else if (rejectTarget.kind === 'bulk') {
        const res = await api<{
          succeeded: string[];
          failed: Array<{ id: string; message: string }>;
        }>('/timesheets/bulk-decide', {
          method: 'POST',
          body: {
            action: 'reject',
            sliceIds: rejectTarget.sliceIds,
            reason: trimmed,
          },
        });
        const ok = res.succeeded?.length ?? 0;
        const fail = res.failed?.length ?? 0;
        if (ok > 0) {
          toast.success(`Rejected ${ok} submission${ok === 1 ? '' : 's'}`);
        }
        if (fail > 0) {
          toast.error(
            `${fail} could not be rejected${res.failed?.[0]?.message ? `: ${res.failed[0].message}` : ''}`,
          );
        }
      } else {
        await api(
          `/timesheets/${rejectTarget.sliceId}/lines/${rejectTarget.line.lineId}/reject`,
          {
            method: 'POST',
            body: { reason: trimmed },
          },
        );
        toast.success('Line rejected');
      }
      setRejectTarget(null);
      setReason('');
      setRejecting(false);
      refreshAfterDecision();
    } catch (err) {
      handleDecisionError(err, 'Could not reject');
      setRejecting(false);
    }
  }

  if (!canApprove) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader
          title="Approvals"
          description="Review submitted time lines and approve or reject them."
          helpKey="approvals"
        />
        <EmptyState
          title="No access"
          description="You need timesheet:approve to review submissions."
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader
        title="Approvals"
        description={pageDescription}
        helpKey="approvals"
        actions={
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              if (tab === 'log') void reloadLog();
              else void reloadPending();
            }}
          >
            Refresh
          </Button>
        }
      />

      {isOrgApprover ? (
        <div className="inline-flex flex-wrap rounded-md border border-border/80 bg-paper p-0.5">
          {(
            [
              ['pending', 'Pending'],
              ['log', 'Log'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                'rounded-lg px-3 py-1.5 text-sm font-medium transition',
                tab === id
                  ? 'bg-card text-ink shadow-sm'
                  : 'text-slate hover:text-ink',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {tab === 'pending' || !isOrgApprover ? (
        <>
          {!loading && !error && data.length > 0 && pendingView === 'managed' ? (
            <p className="text-sm text-slate">
              Showing pending items on projects you own.
            </p>
          ) : null}

          {!loading && !error ? (
            <div className="space-y-3 border-t border-border/50 pt-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[14rem] flex-1">
                  <SearchField
                    value={pendingQuery}
                    onChange={(value) => {
                      setPendingPage(1);
                      setPendingQuery(value);
                    }}
                    label="Search"
                    placeholder="Requester, client, or project"
                  />
                </div>
                <label className="flex flex-col gap-1 text-xs text-slate">
                  Client
                  <Select
                    className="min-w-[160px]"
                    value={pendingClientId}
                    onChange={(e) => {
                      setPendingPage(1);
                      setPendingClientId(e.target.value);
                      setPendingProjectId('all');
                    }}
                  >
                    <option value="all">All clients</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="flex flex-col gap-1 text-xs text-slate">
                  Project
                  <Select
                    className="min-w-[160px]"
                    value={pendingProjectId}
                    onChange={(e) => {
                      setPendingPage(1);
                      setPendingProjectId(e.target.value);
                    }}
                  >
                    <option value="all">All projects</option>
                    {filteredProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>
              {selectedCount > 0 ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/80 bg-paper px-3 py-2">
                  <p className="text-sm text-ink">
                    {selectedCount} selected
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    loading={actingKey === 'bulk'}
                    disabled={Boolean(actingKey)}
                    onClick={() =>
                      setApproveTarget({
                        kind: 'bulk',
                        sliceIds: [...selectedIds],
                      })
                    }
                  >
                    Approve selected
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={Boolean(actingKey)}
                    onClick={() =>
                      setRejectTarget({
                        kind: 'bulk',
                        sliceIds: [...selectedIds],
                      })
                    }
                  >
                    Reject selected
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setSelectedIds(new Set())}
                  >
                    Clear
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {loading ? (
            <ListSkeleton rows={4} />
          ) : error ? (
            <div className="space-y-3 border-t border-border/50 pt-6">
              <p className="text-sm font-medium text-danger">{error}</p>
              <Button
                type="button"
                variant="secondary"
                onClick={() => void reloadPending()}
              >
                Try again
              </Button>
            </div>
          ) : data.length === 0 ? (
            <EmptyState
              title={
                hasPendingSearch
                  ? 'No matching pending items'
                  : 'No pending approvals'
              }
              description={
                hasPendingSearch
                  ? 'Try another search, or clear the search box.'
                  : isOrgApprover
                    ? 'When someone submits a day or week, each project appears here until it is decided.'
                    : 'Nothing on your projects is waiting. When someone submits time on a project you own, it shows up here with a full breakdown.'
              }
            />
          ) : (
            <div className="space-y-3">
            <div className="overflow-hidden rounded-xl border border-navy/10 bg-card shadow-sm shadow-navy/[0.04]">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[920px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-navy/10 bg-navy/[0.06]">
                      <th className={cn(TH, 'w-10')}>
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-coral"
                          checked={allVisibleSelected}
                          onChange={toggleSelectAllVisible}
                          aria-label="Select all pending"
                        />
                      </th>
                      <th className={cn(TH, 'w-10')} aria-label="Expand" />
                      <th className={TH}>Requester</th>
                      <th className={TH}>Client</th>
                      <th className={TH}>Project</th>
                      <th className={TH}>Period</th>
                      <th className={cn(TH, 'text-right')}>Hours</th>
                      <th className={TH}>Submitted</th>
                      <th className={cn(TH, 'text-right')}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.map((item) => {
                      const label =
                        item.user.name || item.user.email || item.userId;
                      const busy =
                        actingKey === `slice:${item.id}` || Boolean(actingKey);
                      const kind =
                        item.periodKind === 'day'
                          ? 'Day'
                          : item.periodKind === 'week'
                            ? 'Week'
                            : 'Period';
                      const linesWaiting = pendingLineCount(item);
                      const waitingMins = pendingDurationMinutes(item);
                      const open = expanded[item.id] ?? false;
                      const tasksWaiting = waitingTasks(item);
                      const clientName = sliceClientName(item);
                      const projectName = sliceProjectName(item);
                      const checked = selectedIds.has(item.id);

                      return (
                        <Fragment key={item.id}>
                          <tr
                            className={cn(
                              'border-b border-navy/10 transition-colors',
                              open
                                ? 'border-l-4 border-l-coral bg-coral-tint/20'
                                : 'border-l-4 border-l-transparent hover:bg-navy/[0.03]',
                            )}
                          >
                            <td className={cn(TD, 'w-10')}>
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-coral"
                                checked={checked}
                                onChange={() => toggleSelected(item.id)}
                                aria-label={`Select ${label}`}
                              />
                            </td>
                            <td className={cn(TD, 'w-10 pr-0')}>
                              <button
                                type="button"
                                onClick={() => toggleExpanded(item.id)}
                                className={cn(
                                  'inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors',
                                  open
                                    ? 'bg-coral-tint text-coral'
                                    : 'text-slate hover:bg-navy/5 hover:text-navy',
                                )}
                                aria-expanded={open}
                                aria-label={
                                  open ? 'Hide time lines' : 'Show time lines'
                                }
                              >
                                <IconChevronDown
                                  className={cn(
                                    'h-4 w-4 transition-transform duration-200',
                                    open ? 'rotate-0' : '-rotate-90',
                                  )}
                                />
                              </button>
                            </td>
                            <td className={cn(TD, 'font-medium text-navy')}>
                              {label}
                            </td>
                            <td className={TD}>
                              <span className="inline-flex max-w-full truncate rounded-md bg-navy/10 px-2 py-1 text-sm font-semibold text-navy">
                                {clientName}
                              </span>
                            </td>
                            <td className={cn(TD, 'font-medium text-ink')}>
                              {projectName}
                            </td>
                            <td className={TD}>
                              <p className="text-navy">
                                {formatRange(item.periodStart, item.periodEnd)}
                              </p>
                              <div className="mt-1">
                                <Badge variant="coral" tone="solid">
                                  {kind}
                                </Badge>
                              </div>
                            </td>
                            <td className={cn(TD, 'text-right')}>
                              <p className="tabular-nums text-base font-semibold text-coral">
                                {formatHoursMinutes(waitingMins)}
                              </p>
                              <p className="mt-0.5 text-[10px] text-slate">
                                {linesWaiting} pending
                              </p>
                            </td>
                            <td className={cn(TD, 'text-slate')}>
                              {formatDateTime(item.submittedAt)}
                            </td>
                            <td className={cn(TD, 'text-right')}>
                              <div className="inline-flex flex-wrap justify-end gap-1.5">
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  loading={actingKey === `slice:${item.id}`}
                                  disabled={busy || linesWaiting === 0}
                                  onClick={() =>
                                    setApproveTarget({ kind: 'all', item })
                                  }
                                >
                                  Approve
                                </Button>
                                <Button
                                  type="button"
                                  variant="danger"
                                  size="sm"
                                  disabled={busy || linesWaiting === 0}
                                  onClick={() => {
                                    setRejectTarget({ kind: 'slice', item });
                                    setReason('');
                                  }}
                                >
                                  Reject
                                </Button>
                              </div>
                            </td>
                          </tr>
                          {open ? (
                            <tr className="border-b border-navy/10 bg-coral-tint/10">
                              <td className="px-3 py-3 sm:px-4" colSpan={9}>
                                {tasksWaiting.length === 0 ? (
                                  <p className="pl-8 text-sm text-slate">
                                    No waiting lines for this project.
                                  </p>
                                ) : (
                                  <div className="ml-8 overflow-hidden rounded-lg border border-coral/20 bg-card shadow-sm shadow-coral/5 sm:ml-10">
                                    <table className="w-full border-collapse text-left text-sm">
                                      <thead>
                                        <tr className="border-b border-coral/15 bg-coral-tint/40">
                                          <th className={cn(TH, 'text-coral-dark/80')}>
                                            Task
                                          </th>
                                          <th className={cn(TH, 'text-coral-dark/80')}>
                                            Ticket
                                          </th>
                                          <th className={cn(TH, 'text-coral-dark/80')}>
                                            Date
                                          </th>
                                          <th className={cn(TH, 'text-coral-dark/80')}>
                                            Time
                                          </th>
                                          <th className={cn(TH, 'text-coral-dark/80')}>
                                            Note
                                          </th>
                                          <th
                                            className={cn(
                                              TH,
                                              'text-right text-coral-dark/80',
                                            )}
                                          >
                                            Actions
                                          </th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {tasksWaiting.flatMap((task) =>
                                          task.waitingDays.map((day) => {
                                            const lineBusy =
                                              actingKey ===
                                              `line:${day.lineId}`;
                                            const ticketRef =
                                              day.ticketReference?.trim() ||
                                              null;
                                            const ticketTypeLbl =
                                              ticketTypeLabel(day.ticketType);
                                            return (
                                              <tr
                                                key={day.lineId}
                                                className="border-b border-border/40 last:border-b-0 hover:bg-navy/[0.02]"
                                              >
                                                <td className={TD}>
                                                  <Badge
                                                    variant="coral"
                                                    tone="solid"
                                                  >
                                                    {task.taskName}
                                                  </Badge>
                                                </td>
                                                <td className={TD}>
                                                  {ticketRef ? (
                                                    <a
                                                      href={`/tickets/${encodeURIComponent(ticketRef)}`}
                                                      className="inline-flex max-w-full items-center gap-1 rounded-md bg-coral/10 px-2 py-0.5 text-xs font-semibold text-coral ring-1 ring-coral/25 hover:bg-coral/15"
                                                      title={
                                                        ticketTypeLbl
                                                          ? `${ticketTypeLbl} · ${ticketRef}`
                                                          : ticketRef
                                                      }
                                                    >
                                                      <span className="truncate">
                                                        {ticketRef}
                                                      </span>
                                                      {ticketTypeLbl ? (
                                                        <span className="font-medium text-coral/80">
                                                          · {ticketTypeLbl}
                                                        </span>
                                                      ) : null}
                                                    </a>
                                                  ) : (
                                                    <span className="text-slate">
                                                      —
                                                    </span>
                                                  )}
                                                </td>
                                                <td
                                                  className={cn(
                                                    TD,
                                                    'text-slate',
                                                  )}
                                                >
                                                  {formatDay(day.entryDate)}
                                                </td>
                                                <td className={TD}>
                                                  <span className="inline-flex rounded-md bg-navy/5 px-2 py-1 tabular-nums text-sm font-medium text-navy">
                                                    {formatDayLineTimeLabel(
                                                      day,
                                                    )}
                                                  </span>
                                                </td>
                                                <td
                                                  className={cn(
                                                    TD,
                                                    'max-w-[16rem] truncate text-slate',
                                                  )}
                                                >
                                                  {day.description?.trim() ||
                                                    '—'}
                                                </td>
                                                <td
                                                  className={cn(
                                                    TD,
                                                    'text-right',
                                                  )}
                                                >
                                                  <div className="inline-flex gap-1.5">
                                                    <Button
                                                      type="button"
                                                      variant="secondary"
                                                      size="sm"
                                                      disabled={Boolean(
                                                        actingKey,
                                                      )}
                                                      loading={lineBusy}
                                                      onClick={() =>
                                                        setApproveTarget({
                                                          kind: 'line',
                                                          sliceId: item.id,
                                                          line: day,
                                                        })
                                                      }
                                                    >
                                                      Approve
                                                    </Button>
                                                    <Button
                                                      type="button"
                                                      variant="danger"
                                                      size="sm"
                                                      disabled={Boolean(
                                                        actingKey,
                                                      )}
                                                      onClick={() => {
                                                        setRejectTarget({
                                                          kind: 'line',
                                                          sliceId: item.id,
                                                          line: day,
                                                        });
                                                        setReason('');
                                                      }}
                                                    >
                                                      Reject
                                                    </Button>
                                                  </div>
                                                </td>
                                              </tr>
                                            );
                                          }),
                                        )}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            <Pagination
              page={pendingPage}
              totalPages={pendingTotalPages}
              total={pendingTotal}
              pageSize={APPROVALS_PAGE_SIZE}
              onPageChange={setPendingPage}
            />
            </div>
          )}
        </>
      ) : (
        <div className="space-y-5">
          <div className="space-y-3 border-t border-border/50 pt-5">
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-xs text-slate">
                Status
                <Select
                  className="min-w-[140px]"
                  value={logStatus}
                  onChange={(e) => {
                    setLogPage(1);
                    setLogStatus(e.target.value as LogStatusFilter);
                  }}
                >
                  <option value="all">All</option>
                  <option value="submitted">Submitted</option>
                  <option value="approved">Approved</option>
                  <option value="rejected">Rejected</option>
                </Select>
              </label>
              <label className="flex flex-col gap-1 text-xs text-slate">
                Person
                <Select
                  className="min-w-[180px]"
                  value={logUserId}
                  onChange={(e) => {
                    setLogPage(1);
                    setLogUserId(e.target.value);
                  }}
                >
                  <option value="">Everyone</option>
                  {members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.user.name || m.user.email}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex flex-col gap-1 text-xs text-slate">
                From
                <Input
                  type="date"
                  value={logDateFrom}
                  onChange={(e) => {
                    setLogPage(1);
                    setLogDateFrom(e.target.value);
                  }}
                  className="w-auto"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-slate">
                To
                <Input
                  type="date"
                  value={logDateTo}
                  onChange={(e) => {
                    setLogPage(1);
                    setLogDateTo(e.target.value);
                  }}
                  className="w-auto"
                />
              </label>
              <div className="ml-auto flex w-full max-w-sm items-end gap-2 sm:w-auto">
                <div className="w-full min-w-[12rem] sm:w-64">
                  <SearchField
                    value={logQuery}
                    onChange={(value) => {
                      setLogPage(1);
                      setLogQuery(value);
                    }}
                    label="Search"
                    placeholder="Requester or project"
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  className="shrink-0"
                  onClick={() => {
                    setLogPage(1);
                    void reloadLog();
                  }}
                >
                  Search
                </Button>
              </div>
            </div>
          </div>

          {logLoading ? (
            <ListSkeleton rows={6} />
          ) : logError ? (
            <div className="space-y-3">
              <p className="text-sm font-medium text-danger">{logError}</p>
              <Button
                type="button"
                variant="secondary"
                onClick={() => void reloadLog()}
              >
                Try again
              </Button>
            </div>
          ) : logItems.length === 0 ? (
            <EmptyState
              title={
                hasLogSearch
                  ? 'No matching log rows'
                  : 'No matching submissions'
              }
              description={
                hasLogSearch
                  ? 'Try another search, or clear the search box.'
                  : 'Adjust the filters, or wait for the next timesheet submission.'
              }
            />
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-slate">
                {logTotal} submission{logTotal === 1 ? '' : 's'}
                {hasLogSearch ? ' matching search' : ''}
              </p>
              <div className="overflow-x-auto border-t border-border/50">
                <table className="w-full min-w-[1040px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-navy/15">
                      <th className={cn(TH, 'w-10')} aria-label="Expand" />
                      <th className={TH}>Requester</th>
                      <th className={TH}>Client</th>
                      <th className={TH}>Project</th>
                      <th className={TH}>Approver</th>
                      <th className={TH}>Period</th>
                      <th className={cn(TH, 'text-right')}>Hours</th>
                      <th className={TH}>Status</th>
                      <th className={TH}>Submitted</th>
                      <th className={TH}>Decided</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logItems.map((row) => {
                      const open = logExpanded[row.sliceId] ?? false;
                      return (
                        <Fragment key={row.sliceId}>
                          <tr className="border-b border-navy/10">
                            <td className={cn(TD, 'w-10 pr-0')}>
                              <ExpandToggle
                                open={open}
                                onToggle={() =>
                                  setLogExpanded((prev) => ({
                                    ...prev,
                                    [row.sliceId]: !open,
                                  }))
                                }
                              />
                            </td>
                            <td className={TD}>
                              <p className="font-medium text-navy">
                                {row.requesterName}
                              </p>
                              <p className="text-xs text-slate">
                                {row.requesterEmail}
                              </p>
                            </td>
                            <td className={cn(TD, 'text-slate')}>
                              {row.clientName || '—'}
                            </td>
                            <td className={cn(TD, 'text-navy')}>
                              {row.projectName}
                            </td>
                            <td className={cn(TD, 'text-navy')}>
                              {row.approverName || '—'}
                            </td>
                            <td className={cn(TD, 'text-slate')}>
                              {formatRange(row.periodStart, row.periodEnd)}
                            </td>
                            <td
                              className={cn(
                                TD,
                                'text-right tabular-nums text-navy',
                              )}
                            >
                              {formatHoursMinutes(row.durationMinutes)}
                            </td>
                            <td className={TD}>
                              <span
                                className={cn(
                                  row.status === 'approved'
                                    ? 'text-navy'
                                    : row.status === 'rejected'
                                      ? 'text-danger'
                                      : 'text-slate',
                                )}
                              >
                                {statusLabel(row.status)}
                              </span>
                              {row.reason ? (
                                <p
                                  className="mt-0.5 max-w-[14rem] text-xs text-slate"
                                  title={row.reason}
                                >
                                  {row.reason}
                                </p>
                              ) : null}
                            </td>
                            <td className={cn(TD, 'text-slate')}>
                              {formatDateTime(row.submittedAt)}
                            </td>
                            <td className={cn(TD, 'text-slate')}>
                              {formatDateTime(row.decidedAt)}
                            </td>
                          </tr>
                          <ExpandDetailRow colSpan={10} open={open}>
                            <SliceDetailPanel
                              detailPath={`/timesheets/approvals-log/${row.sliceId}`}
                            />
                          </ExpandDetailRow>
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={logPage}
                totalPages={logTotalPages}
                total={logTotal}
                pageSize={APPROVALS_PAGE_SIZE}
                onPageChange={setLogPage}
              />
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(rejectTarget)}
        title={
          rejectTarget?.kind === 'line'
            ? 'Reject this time?'
            : rejectTarget?.kind === 'bulk'
              ? `Reject ${rejectTarget.sliceIds.length} selected?`
              : 'Reject pending lines?'
        }
        description={
          rejectTarget?.kind === 'line'
            ? `This line goes back to the member so they can edit and resubmit${
                rejectTarget.line.ticketReference
                  ? ` (${rejectTarget.line.ticketReference})`
                  : ''
              }. A reason is required.`
            : rejectTarget?.kind === 'bulk'
              ? 'Every waiting line on the selected project submissions will be rejected. Members can edit and resubmit. A reason is required.'
              : 'Every waiting line on this project slice will be rejected. The member can edit and resubmit. A reason is required.'
        }
        confirmLabel="Reject"
        danger
        loading={rejecting}
        onConfirm={() => void handleRejectConfirm()}
        onCancel={() => {
          if (!rejecting) setRejectTarget(null);
        }}
      >
        <label className="block text-sm text-ink">
          Reason
          <textarea
            className="mt-1.5 w-full rounded-md border border-border bg-paper px-3 py-2 text-sm text-ink outline-none focus:ring-2 focus:ring-coral/40"
            rows={4}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="What needs to change?"
            disabled={rejecting}
          />
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={approveTarget?.kind === 'line'}
        title="Approve this time?"
        description={
          approveTarget?.kind === 'line'
            ? `Approve ${formatDayLineTimeLabel(approveTarget.line)} on ${formatDay(approveTarget.line.entryDate)}${
                approveTarget.line.ticketReference
                  ? ` · ${approveTarget.line.ticketReference}`
                  : ''
              }${
                approveTarget.line.description
                  ? ` — “${approveTarget.line.description}”`
                  : ''
              }. This locks the line for the member.`
            : ''
        }
        confirmLabel="Approve"
        loading={
          approveTarget?.kind === 'line'
            ? actingKey === `line:${approveTarget.line.lineId}`
            : false
        }
        onConfirm={() => {
          if (approveTarget?.kind === 'line') {
            void handleApproveLine(approveTarget.sliceId, approveTarget.line);
          }
        }}
        onCancel={() => setApproveTarget(null)}
      />

      <ConfirmDialog
        open={approveTarget?.kind === 'all'}
        title="Approve pending lines?"
        description={
          approveTarget?.kind === 'all'
            ? `Approve every waiting line for ${approveTarget.item.user?.name || approveTarget.item.user?.email || 'this member'} (${formatRange(approveTarget.item.periodStart, approveTarget.item.periodEnd)}). Approved time becomes locked.`
            : ''
        }
        confirmLabel="Approve"
        loading={
          approveTarget?.kind === 'all'
            ? actingKey === `slice:${approveTarget.item.id}`
            : false
        }
        onConfirm={() => {
          if (approveTarget?.kind === 'all') {
            void handleApproveAll(approveTarget.item);
          }
        }}
        onCancel={() => setApproveTarget(null)}
      />

      <ConfirmDialog
        open={approveTarget?.kind === 'bulk'}
        title={
          approveTarget?.kind === 'bulk'
            ? `Approve ${approveTarget.sliceIds.length} selected?`
            : 'Approve selected?'
        }
        description="Approve every waiting line on the selected project submissions. Approved time becomes locked."
        confirmLabel="Approve selected"
        loading={actingKey === 'bulk'}
        onConfirm={() => {
          if (approveTarget?.kind === 'bulk') {
            void handleBulkApprove(approveTarget.sliceIds);
          }
        }}
        onCancel={() => setApproveTarget(null)}
      />
    </div>
  );
}
