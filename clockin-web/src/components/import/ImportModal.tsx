'use client';

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type InputHTMLAttributes,
} from 'react';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { Modal } from '@/components/common/Modal';
import { Pagination } from '@/components/common/Pagination';
import { useToast } from '@/components/common/Toast';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { Select } from '@/components/ui/Select';
import { api } from '@/lib/api-client';
import { getErrorMessage } from '@/lib/get-error-message';
import {
  downloadImportTemplate,
  parseImportFile,
  type ImportKind,
  type ParsedImportRow,
} from '@/lib/import-file';
import { cn } from '@/lib/cn';
import { formatDisplayYearMonth } from '@/lib/date-range';
import type {
  ClientImportRow,
  ImportClientLookup,
  ImportCommitResult,
  ImportPreviewResponse,
  ImportProjectLookup,
  ImportRowStatus,
  ImportSummary,
  LeaveImportRow,
  ProjectImportRow,
  TaskImportRow,
  TicketImportRow,
  TimeImportRow,
} from '@/types/api';

type ImportModalProps = {
  open: boolean;
  kind: ImportKind;
  onClose: () => void;
  onImported: () => void;
  /** Required when kind is leave — selected Leave tab month (YYYY-MM). */
  yearMonth?: string;
};

type PreviewRow =
  | ClientImportRow
  | ProjectImportRow
  | TaskImportRow
  | TicketImportRow
  | LeaveImportRow
  | TimeImportRow;

type DraftRow = ParsedImportRow & {
  excluded?: boolean;
  clientId?: string | null;
  projectId?: string | null;
  createClient?: boolean;
  createProject?: boolean;
};

const KIND_LABEL: Record<ImportKind, string> = {
  clients: 'Clients',
  projects: 'Projects',
  tasks: 'Tasks',
  tickets: 'Tickets',
  leave: 'Leave',
  time: 'Timesheet',
};

const ENDPOINT: Record<ImportKind, string> = {
  clients: '/imports/clients',
  projects: '/imports/projects',
  tasks: '/imports/tasks',
  tickets: '/imports/tickets',
  leave: '/imports/leave',
  time: '/imports/time',
};

const LEAVE_PREVIEW_PAGE_SIZE = 15;
const TIME_PREVIEW_PAGE_SIZE = 25;

function statusTone(status: ImportRowStatus): string {
  switch (status) {
    case 'create':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'update':
      return 'bg-sky-50 text-sky-800 border-sky-200';
    case 'skip':
      return 'bg-slate-100 text-slate-700 border-slate-200';
    case 'error':
      return 'bg-red-50 text-danger border-red-200';
    case 'excluded':
      return 'bg-amber-50 text-amber-800 border-amber-200';
  }
}

function statusLabel(status: ImportRowStatus): string {
  switch (status) {
    case 'create':
      return 'Create';
    case 'update':
      return 'Update';
    case 'skip':
      return 'Skip';
    case 'error':
      return 'Error';
    case 'excluded':
      return 'Removed';
  }
}

function emptySummary(): ImportSummary {
  return { create: 0, update: 0, skip: 0, error: 0, excluded: 0 };
}

/** Quiet inline field — avoids a wall of white bordered boxes in the preview. */
const cellFieldClass =
  'w-full rounded-md border border-transparent bg-transparent px-2 py-1.5 text-sm text-navy outline-none transition placeholder:text-slate/45 hover:border-navy/15 hover:bg-card/70 focus:border-navy/25 focus:bg-card disabled:opacity-60';

function CellInput({
  className,
  ...rest
}: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(cellFieldClass, className)} {...rest} />;
}

function EditField({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string | null | undefined;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label className="min-w-0 block">
      <span className="text-[11px] font-medium uppercase tracking-wide text-navy/45">
        {label}
      </span>
      <CellInput
        className="mt-0.5 !border-navy/20 !bg-card"
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** Resolve client id from explicit pick, preview match, or unique lookup name. */
function resolveImportClientId(
  clientId: string | null | undefined,
  clientName: string | null | undefined,
  matchedClientId: string | null | undefined,
  clients: ImportClientLookup[],
): string | null {
  if (clientId) return clientId;
  if (matchedClientId) return matchedClientId;
  const key = (clientName ?? '').trim().toLowerCase();
  if (!key) return null;
  const matches = clients.filter(
    (c) => c.name.trim().toLowerCase() === key,
  );
  return matches[0]?.id ?? null;
}

type TimeStatusFilter = 'all' | 'create' | 'error' | 'removed';

function SummaryChip({
  label,
  count,
  tone,
  active,
  onClick,
}: {
  label: string;
  count: number;
  tone: string;
  active?: boolean;
  onClick?: () => void;
}) {
  if (count <= 0 && !onClick) return null;
  if (count <= 0) return null;
  const className = cn(
    'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium',
    tone,
    onClick && 'cursor-pointer hover:opacity-90',
    active && 'ring-2 ring-coral/40',
  );
  if (onClick) {
    return (
      <button type="button" className={className} onClick={onClick}>
        <span className="tabular-nums">{count}</span> {label}
      </button>
    );
  }
  return (
    <span className={className}>
      <span className="tabular-nums">{count}</span> {label}
    </span>
  );
}

/**
 * FIX 2 — upload → editable preview (live re-validate) → confirm → commit.
 * Never writes until Confirm; errored rows are skipped on commit.
 */
export function ImportModal({
  open,
  kind,
  onClose,
  onImported,
  yearMonth,
}: ImportModalProps) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewSeq = useRef(0);

  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [previewRows, setPreviewRows] = useState<PreviewRow[]>([]);
  const [summary, setSummary] = useState<ImportSummary>(emptySummary());
  const [clients, setClients] = useState<ImportClientLookup[]>([]);
  const [projects, setProjects] = useState<ImportProjectLookup[]>([]);
  const [canCreateClient, setCanCreateClient] = useState(false);
  const [canCreateProject, setCanCreateProject] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [result, setResult] = useState<ImportCommitResult | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [expandedTicketKeys, setExpandedTicketKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const [leavePreviewPage, setLeavePreviewPage] = useState(1);
  const [timeStatusFilter, setTimeStatusFilter] =
    useState<TimeStatusFilter>('all');
  const [previewFailed, setPreviewFailed] = useState(false);

  const reset = useCallback(() => {
    if (previewTimer.current) clearTimeout(previewTimer.current);
    setDrafts([]);
    setPreviewRows([]);
    setSummary(emptySummary());
    setClients([]);
    setProjects([]);
    setCanCreateClient(false);
    setCanCreateProject(false);
    setParseError(null);
    setPreviewLoading(false);
    setPreviewFailed(false);
    setConfirmOpen(false);
    setCommitting(false);
    setResult(null);
    setFileName(null);
    setTimeStatusFilter('all');
    setExpandedTicketKeys(new Set());
    setLeavePreviewPage(1);
    if (fileRef.current) fileRef.current.value = '';
  }, []);

  useEffect(() => {
    if (!open) reset();
  }, [open, reset]);

  const buildPayloadRows = useCallback(
    (rows: DraftRow[]) => {
      if (kind === 'clients') {
        return rows.map((r) => ({
          rowKey: r.rowKey,
          clientName: r.clientName ?? '',
          excluded: Boolean(r.excluded),
        }));
      }
      if (kind === 'projects') {
        return rows.map((r) => ({
          rowKey: r.rowKey,
          clientName: r.clientName ?? '',
          projectName: r.projectName ?? '',
          clientId: r.clientId || null,
          createClient: Boolean(r.createClient),
          excluded: Boolean(r.excluded),
        }));
      }
      if (kind === 'tickets') {
        return rows.map((r) => ({
          rowKey: r.rowKey,
          clientName: r.clientName ?? '',
          reference: r.reference ?? '',
          title: r.title ?? '',
          status: r.ticketStatus ?? '',
          priority: r.priority ?? null,
          ticketType: r.ticketType ?? '',
          agentName: r.agentName ?? null,
          groupName: r.groupName ?? null,
          openedAt: r.openedAt ?? null,
          dueAt: r.dueAt ?? null,
          resolvedAt: r.resolvedAt ?? null,
          closedAt: r.closedAt ?? null,
          initialResponseAt: r.initialResponseAt ?? null,
          firstResponseDuration: r.firstResponseDuration ?? null,
          resolutionDuration: r.resolutionDuration ?? null,
          tags: r.tags ?? null,
          internalAgentName: r.internalAgentName ?? null,
          ticketPriority: r.ticketPriority ?? null,
          workstream: r.workstream ?? null,
          contactName: r.contactName ?? null,
          contactEmail: r.contactEmail ?? null,
          contactExternalId: r.contactExternalId ?? null,
          source: r.source ?? null,
          projectName: r.projectName ?? null,
          projectId: r.projectId || null,
          crApprovalStatus: r.crApprovalStatus ?? null,
          crValue: r.crValue ?? null,
          crValueCurrency: r.crValueCurrency ?? null,
          clientId: r.clientId || null,
          excluded: Boolean(r.excluded),
        }));
      }
      if (kind === 'leave') {
        return rows.map((r) => ({
          rowKey: r.rowKey,
          name: r.memberName ?? '',
          email: r.memberEmail ?? '',
          leaveDays: r.leaveDays ?? '',
          excluded: Boolean(r.excluded),
        }));
      }
      if (kind === 'time') {
        return rows.map((r) => ({
          rowKey: r.rowKey,
          name: r.memberName ?? '',
          email: r.memberEmail ?? '',
          clientName: r.clientName ?? '',
          projectName: r.projectName ?? '',
          taskName: r.taskName ?? '',
          description: r.description ?? '',
          startDate: r.startDate ?? '',
          endDate: r.endDate ?? '',
          startTime: r.startTime ?? '',
          endTime: r.endTime ?? '',
          durationH: r.durationH ?? '',
          durationDecimal: r.durationDecimal ?? '',
          approvalStatus: r.approvalStatus ?? '',
          excluded: Boolean(r.excluded),
        }));
      }
      return rows.map((r) => ({
        rowKey: r.rowKey,
        taskName: r.taskName ?? '',
        projectName: r.projectName ?? '',
        clientName: r.clientName ?? '',
        clientId: r.clientId || null,
        projectId: r.projectId || null,
        createClient: Boolean(r.createClient),
        createProject: Boolean(r.createProject),
        excluded: Boolean(r.excluded),
      }));
    },
    [kind],
  );

  const runPreview = useCallback(
    async (rows: DraftRow[], immediate = false) => {
      if (!rows.length) {
        setPreviewRows([]);
        setSummary(emptySummary());
        return;
      }

      const doFetch = async () => {
        const seq = ++previewSeq.current;
        setPreviewLoading(true);
        try {
          if (kind === 'leave' && !yearMonth) {
            toast.error('Select a month before importing leave');
            setPreviewLoading(false);
            return;
          }
          const body =
            kind === 'leave'
              ? { yearMonth, rows: buildPayloadRows(rows) }
              : { rows: buildPayloadRows(rows) };
          const res = await api<ImportPreviewResponse<PreviewRow>>(
            `${ENDPOINT[kind]}/preview`,
            { method: 'POST', body },
          );
          if (seq !== previewSeq.current) return;
          setPreviewFailed(false);
          setPreviewRows(res.rows);
          setSummary(res.summary);
          setClients(res.lookups.clients ?? []);
          setProjects(res.lookups.projects ?? []);
          setCanCreateClient(Boolean(res.canCreateClient));
          setCanCreateProject(Boolean(res.canCreateProject));
        } catch (err) {
          if (seq !== previewSeq.current) return;
          setPreviewFailed(true);
          setPreviewRows([]);
          setSummary(emptySummary());
          toast.error(getErrorMessage(err, 'Could not validate import'));
        } finally {
          if (seq === previewSeq.current) setPreviewLoading(false);
        }
      };

      if (previewTimer.current) clearTimeout(previewTimer.current);
      if (immediate) {
        await doFetch();
      } else {
        previewTimer.current = setTimeout(() => {
          void doFetch();
        }, 280);
      }
    },
    [kind, yearMonth, toast, buildPayloadRows],
  );

  async function handleFile(file: File | null) {
    if (!file) return;
    setParseError(null);
    setResult(null);
    setFileName(file.name);
    try {
      const parsed = await parseImportFile(kind, file);
      const next: DraftRow[] = parsed.map((r) => ({ ...r }));
      setLeavePreviewPage(1);
      setDrafts(next);
      await runPreview(next, true);
    } catch (err) {
      const message = getErrorMessage(err, 'Could not read file');
      reset();
      setParseError(message);
      setFileName(file.name);
    }
  }

  function updateDraft(rowKey: string, patch: Partial<DraftRow>) {
    setDrafts((prev) => {
      const next = prev.map((r) =>
        r.rowKey === rowKey ? { ...r, ...patch } : r,
      );
      void runPreview(next);
      return next;
    });
  }

  function removeRow(rowKey: string) {
    updateDraft(rowKey, { excluded: true });
  }

  function restoreRow(rowKey: string) {
    updateDraft(rowKey, { excluded: false });
  }

  const previewByKey = useMemo(() => {
    const map = new Map<string, PreviewRow>();
    for (const row of previewRows) map.set(row.rowKey, row);
    return map;
  }, [previewRows]);

  const writableCount = summary.create + (summary.update ?? 0);
  const canCommit =
    writableCount > 0 &&
    !previewLoading &&
    !committing &&
    ((kind !== 'time' && kind !== 'tickets') ||
      (!previewFailed && summary.error === 0));

  async function handleCommit() {
    if (kind === 'leave' && !yearMonth) {
      toast.error('Select a month before importing leave');
      return;
    }
    setCommitting(true);
    try {
      const body =
        kind === 'leave'
          ? { yearMonth, rows: buildPayloadRows(drafts) }
          : { rows: buildPayloadRows(drafts) };
      const res = await api<ImportCommitResult>(`${ENDPOINT[kind]}/commit`, {
        method: 'POST',
        body,
      });
      setResult(res);
      setConfirmOpen(false);
      toast.success(res.message);
      onImported();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Import failed'));
    } finally {
      setCommitting(false);
    }
  }

  function handleClose() {
    if (committing) return;
    onClose();
  }

  const title =
    kind === 'leave' && yearMonth
      ? `Import leave · ${formatDisplayYearMonth(yearMonth)}`
      : `Import ${KIND_LABEL[kind]}`;
  const hasPreview = drafts.length > 0 || Boolean(result);
  const tableFirstPreview =
    hasPreview && (kind === 'time' || kind === 'tickets');
  const modalSize = !hasPreview
    ? 'md'
    : kind === 'tickets' || (kind === 'time' && hasPreview)
      ? 'full'
      : kind === 'leave' || kind === 'time'
        ? '2xl'
        : kind === 'clients'
          ? 'lg'
          : kind === 'tasks'
            ? '2xl'
            : 'xl';

  const leavePreviewTotalPages = Math.max(
    1,
    Math.ceil(drafts.length / LEAVE_PREVIEW_PAGE_SIZE),
  );
  const leavePreviewDrafts = useMemo(() => {
    if (kind !== 'leave') return drafts;
    const start = (leavePreviewPage - 1) * LEAVE_PREVIEW_PAGE_SIZE;
    return drafts.slice(start, start + LEAVE_PREVIEW_PAGE_SIZE);
  }, [kind, drafts, leavePreviewPage]);

  const timeFilteredDrafts = useMemo(() => {
    if (kind !== 'time' && kind !== 'tickets') return drafts;
    return drafts.filter((d) => {
      if (timeStatusFilter === 'all') return true;
      if (timeStatusFilter === 'removed') return Boolean(d.excluded);
      if (d.excluded) return false;
      const preview = previewByKey.get(d.rowKey);
      if (timeStatusFilter === 'error') {
        if (!preview) return !previewLoading;
        return preview.status === 'error';
      }
      if (timeStatusFilter === 'create') {
        if (kind === 'tickets') {
          return (
            preview?.status === 'create' || preview?.status === 'update'
          );
        }
        return preview?.status === 'create';
      }
      return true;
    });
  }, [kind, drafts, timeStatusFilter, previewByKey, previewLoading]);

  const timePreviewTotalPages = Math.max(
    1,
    Math.ceil(timeFilteredDrafts.length / TIME_PREVIEW_PAGE_SIZE),
  );
  const timePreviewDrafts = useMemo(() => {
    if (kind !== 'time' && kind !== 'tickets') return drafts;
    const start = (leavePreviewPage - 1) * TIME_PREVIEW_PAGE_SIZE;
    return timeFilteredDrafts.slice(start, start + TIME_PREVIEW_PAGE_SIZE);
  }, [kind, drafts, timeFilteredDrafts, leavePreviewPage]);
  const ticketsPreviewDrafts = timePreviewDrafts;

  const clientsLoadKey = useMemo(
    () => (clients.length ? clients.map((c) => c.id).join(',') : ''),
    [clients],
  );

  const loadClientOptions = useCallback(async () => {
    return clients.map((c) => ({ id: c.id, label: c.name }));
  }, [clients]);

  useEffect(() => {
    if (kind !== 'leave' && kind !== 'time' && kind !== 'tickets') return;
    const totalPages =
      kind === 'time' || kind === 'tickets'
        ? timePreviewTotalPages
        : leavePreviewTotalPages;
    if (leavePreviewPage > totalPages) {
      setLeavePreviewPage(totalPages);
    }
  }, [
    kind,
    leavePreviewPage,
    leavePreviewTotalPages,
    timePreviewTotalPages,
  ]);

  function applyTimeFilter(next: TimeStatusFilter) {
    setTimeStatusFilter(next);
    setLeavePreviewPage(1);
  }

  function toggleTicketExpand(rowKey: string) {
    setExpandedTicketKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  }

  return (
    <>
      <Modal
        open={open}
        title={title}
        description={
          kind === 'tickets'
            ? hasPreview
              ? 'Review Create/Update rows, fix any errors, then confirm.'
              : 'Upload a Freshdesk CSV or Excel export to preview.'
            : kind === 'leave'
              ? hasPreview
                ? `Review Update rows for ${yearMonth ? formatDisplayYearMonth(yearMonth) : 'the selected month'}, fix errors, then confirm.`
                : `Upload CSV or Excel (name, email, leave days) for ${yearMonth ? formatDisplayYearMonth(yearMonth) : 'the selected month'}.`
              : kind === 'time'
                ? hasPreview
                  ? 'Email must match an active Team member.'
                  : 'Upload a Clockify detailed report or the timesheet template.'
                : 'Upload a CSV or Excel file, review the preview, then confirm. Only Create rows are written.'
        }
        onClose={handleClose}
        size={modalSize}
        compactHeader={tableFirstPreview}
        className={
          tableFirstPreview
            ? 'h-[92vh] max-h-[92vh] sm:rounded-xl'
            : undefined
        }
        bodyClassName={
          tableFirstPreview
            ? 'flex min-h-0 flex-1 flex-col overflow-hidden px-0 py-0'
            : undefined
        }
        footerClassName={
          tableFirstPreview ? 'block px-3 py-2' : undefined
        }
        headerActions={
          tableFirstPreview ? (
            <>
              {fileName ? (
                <span
                  className="hidden max-w-[16rem] truncate text-[11px] text-slate lg:inline"
                  title={fileName}
                >
                  {fileName}
                </span>
              ) : null}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={committing}
                onClick={() => fileRef.current?.click()}
              >
                Replace file
              </Button>
              <button
                type="button"
                className="text-xs font-medium text-slate underline-offset-2 hover:underline"
                onClick={() => downloadImportTemplate(kind)}
              >
                Template
              </button>
            </>
          ) : undefined
        }
        footer={
          (kind === 'time' || kind === 'tickets') &&
          tableFirstPreview &&
          drafts.length > 0 &&
          !result ? (
            <Pagination
              layout="bar"
              className="mt-0"
              page={leavePreviewPage}
              totalPages={timePreviewTotalPages}
              total={timeFilteredDrafts.length}
              pageSize={TIME_PREVIEW_PAGE_SIZE}
              onPageChange={setLeavePreviewPage}
              endSlot={
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleClose}
                    disabled={committing}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canCommit}
                    onClick={() => setConfirmOpen(true)}
                  >
                    Import {writableCount > 0 ? `(${writableCount})` : ''}
                  </Button>
                </>
              }
            />
          ) : (
            <>
              <Button
                type="button"
                variant="secondary"
                onClick={handleClose}
                disabled={committing}
              >
                {result ? 'Close' : 'Cancel'}
              </Button>
              {!result ? (
                <Button
                  type="button"
                  disabled={!canCommit}
                  onClick={() => setConfirmOpen(true)}
                >
                  Import {writableCount > 0 ? `(${writableCount})` : ''}
                </Button>
              ) : null}
            </>
          )
        }
      >
        <div
          className={cn(
            'flex min-h-0 flex-col gap-3',
            tableFirstPreview && 'h-full min-h-0 flex-1 gap-0',
          )}
        >
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            className="sr-only"
            onChange={(e) => {
              void handleFile(e.target.files?.[0] ?? null);
            }}
          />
          {!tableFirstPreview ? (
            <div className="shrink-0 space-y-2">
              <button
                type="button"
                disabled={committing}
                onClick={() => fileRef.current?.click()}
                className={cn(
                  'flex w-full flex-col items-start gap-1 rounded-xl border border-dashed border-navy/20 bg-paper px-4 py-3.5 text-left transition',
                  'hover:border-coral/45 hover:bg-coral-tint/40',
                  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral',
                )}
              >
                <span className="text-sm font-semibold text-navy">
                  {fileName ? 'Replace file' : 'Upload file to import'}
                </span>
                <span className="text-xs text-slate">
                  {fileName
                    ? fileName
                    : 'CSV or Excel (.xlsx). Preview rows before you commit.'}
                </span>
              </button>
              <p className="text-xs text-slate">
                Need the column layout?{' '}
                <button
                  type="button"
                  className="font-medium text-coral underline-offset-2 hover:underline"
                  onClick={() => downloadImportTemplate(kind)}
                >
                  Download template
                </button>
                {kind === 'time'
                  ? ' — Clockify detailed report exports are also accepted.'
                  : null}
              </p>
            </div>
          ) : null}

          {parseError ? (
            <p
              className={cn(
                'shrink-0 text-sm font-medium text-danger',
                tableFirstPreview && 'px-3 py-2',
              )}
            >
              {parseError}
            </p>
          ) : null}

          {result ? (
            <div
              className={cn(
                'shrink-0 border-b border-navy/15 pb-3 text-sm text-ink',
                tableFirstPreview && 'px-3 pt-2',
              )}
            >
              <p className="font-medium">Import complete</p>
              <p className="mt-1 text-slate">{result.message}</p>
            </div>
          ) : null}

          {drafts.length > 0 && !result ? (
            <div
              className={cn(
                'flex min-h-0 flex-col gap-3',
                tableFirstPreview && 'min-h-0 flex-1 gap-0',
              )}
            >
              <div
                className={cn(
                  'flex shrink-0 flex-col gap-2',
                  tableFirstPreview &&
                    'gap-0 border-b border-navy/10 px-3 py-1.5',
                )}
              >
                {kind === 'time' || kind === 'tickets' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {(
                      [
                        ['all', 'All'],
                        ['create', 'Ready'],
                        ['error', 'Errors'],
                        ['removed', 'Removed'],
                      ] as const
                    ).map(([value, label]) => {
                      const count =
                        value === 'all'
                          ? drafts.length
                          : value === 'create'
                            ? kind === 'tickets'
                              ? writableCount
                              : summary.create
                            : value === 'error'
                              ? summary.error
                              : summary.excluded;
                      return (
                        <button
                          key={value}
                          type="button"
                          className={cn(
                            'rounded-md border px-2.5 py-1 text-sm font-medium transition',
                            timeStatusFilter === value
                              ? 'border-coral/50 bg-coral-tint text-navy'
                              : 'border-navy/15 bg-card text-slate hover:border-navy/25',
                          )}
                          onClick={() => applyTimeFilter(value)}
                        >
                          {label}
                          <span className="ml-1.5 tabular-nums text-navy/55">
                            {count}
                          </span>
                        </button>
                      );
                    })}
                    {summary.error > 0 ? (
                      <span className="text-[11px] text-amber-900">
                        {kind === 'tickets'
                          ? 'Fix or remove errors before import — match client/project or Type/Status'
                          : 'Fix or remove errors before import'}
                      </span>
                    ) : null}
                    {previewLoading ? (
                      <span className="text-xs text-slate">Updating…</span>
                    ) : null}
                    {previewFailed ? (
                      <span className="text-xs text-danger">
                        Validation failed — re-upload or edit to retry
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <SummaryChip
                        label="create"
                        count={summary.create}
                        tone="border-emerald-200 bg-emerald-50 text-emerald-800"
                      />
                      <SummaryChip
                        label="update"
                        count={summary.update}
                        tone="border-sky-200 bg-sky-50 text-sky-800"
                      />
                      <SummaryChip
                        label="skip"
                        count={summary.skip}
                        tone="border-slate-200 bg-slate-100 text-slate-700"
                      />
                      <SummaryChip
                        label="error"
                        count={summary.error}
                        tone="border-red-200 bg-red-50 text-danger"
                      />
                      <SummaryChip
                        label="removed"
                        count={summary.excluded}
                        tone="border-amber-200 bg-amber-50 text-amber-800"
                      />
                      {previewLoading ? (
                        <span className="text-xs text-slate">Updating…</span>
                      ) : null}
                    </div>
                    {kind === 'leave' ? (
                      <p className="text-xs text-slate">
                        Rows match people by email (or unique name). Update
                        writes leave days for{' '}
                        {yearMonth
                          ? formatDisplayYearMonth(yearMonth)
                          : 'the selected month'}
                        .
                      </p>
                    ) : null}
                  </>
                )}
              </div>

              {kind !== 'time' &&
              kind !== 'tickets' &&
              summary.error > 0 ? (
                <p className="shrink-0 rounded-lg border border-amber-200/80 bg-amber-50/90 px-3 py-2 text-sm text-amber-950">
                  {kind === 'leave' ? (
                    <>
                      {summary.error}{' '}
                      {summary.error === 1 ? 'row' : 'rows'} couldn’t be
                      matched or have invalid leave days — see Status for each
                      row.
                    </>
                  ) : (
                    <>
                      {summary.error}{' '}
                      {summary.error === 1 ? 'row needs' : 'rows need'} a fix —
                      {kind === 'clients'
                        ? ' correct the name'
                        : kind === 'projects'
                          ? ' correct the name or choose an existing client under Link to client'
                          : ' correct the name or choose an existing client / project in the link columns'}
                      .
                    </>
                  )}
                </p>
              ) : null}

              {kind === 'time' ? (
                <div className="relative min-h-0 flex-1 overflow-auto bg-card">
                  {previewFailed ? (
                    <p className="px-3 py-6 text-sm text-slate">
                      Fix validation to see rows. Re-upload the file or edit a
                      field after validation succeeds.
                    </p>
                  ) : (
                    <table className="w-full min-w-[88rem] border-separate border-spacing-0 text-left text-[13px]">
                      <thead>
                        <tr>
                          {(
                            [
                              ['Match', true],
                              ['Name', false],
                              ['Email', false],
                              ['Client', false],
                              ['Project', false],
                              ['Task', false],
                              ['Description', false],
                              ['Start date', false],
                              ['End date', false],
                              ['Start time', false],
                              ['End time', false],
                              ['Duration (h)', false],
                              ['Duration (decimal)', false],
                              ['Approval', false],
                              ['Actions', false],
                            ] as const
                          ).map(([label, sticky]) => (
                            <th
                              key={label}
                              className={cn(
                                'sticky top-0 z-30 border-b border-navy/15 bg-[#ececf0] px-1.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-navy/70',
                                sticky &&
                                  'left-0 z-40 border-r border-navy/15 shadow-[3px_0_6px_-2px_rgba(15,23,42,0.12)]',
                                label === 'Actions' && 'text-right',
                                label === 'Description' && 'min-w-[11rem]',
                              )}
                            >
                              {label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {timePreviewDrafts.map((draft) => {
                          const preview = previewByKey.get(draft.rowKey) as
                            | TimeImportRow
                            | undefined;
                          const isRemoved = Boolean(draft.excluded);
                          const isValidating =
                            !preview && previewLoading && !previewFailed;
                          const status: ImportRowStatus | null = isRemoved
                            ? 'excluded'
                            : preview
                              ? preview.status
                              : isValidating
                                ? null
                                : previewLoading
                                  ? null
                                  : 'error';
                          const reason = preview?.reason
                            ? preview.reason
                            : !preview &&
                                !previewLoading &&
                                !previewFailed &&
                                !isRemoved
                              ? 'Row was not returned by validation'
                              : undefined;
                          const matchHint =
                            preview?.status === 'create' &&
                            preview.matchedMemberName
                              ? `Matched: ${preview.matchedMemberName}`
                              : null;
                          const statusDetail = reason || matchHint;
                          const entryStatusValue =
                            (draft.approvalStatus ?? '')
                              .trim()
                              .toLowerCase() === 'approved'
                              ? 'approved'
                              : 'draft';
                          /** Opaque hover only — translucent navy tint lets scroll content bleed through sticky Match. */
                          const cellClass =
                            'border-b border-navy/[0.08] bg-card px-1.5 py-1 align-middle group-hover:bg-[#f0f0f3]';
                          const compactInput =
                            '!rounded !border-navy/15 !px-2 !py-1 text-[13px] leading-tight';
                          return (
                            <tr
                              key={draft.rowKey}
                              className={cn(
                                'group',
                                isRemoved && 'opacity-50',
                              )}
                            >
                              <td
                                className={cn(
                                  cellClass,
                                  'sticky left-0 z-20 w-[12rem] min-w-[12rem] max-w-[12rem] overflow-hidden border-r border-navy/15 shadow-[3px_0_6px_-2px_rgba(15,23,42,0.12)] group-hover:bg-[#f0f0f3]',
                                )}
                              >
                                {isValidating || status == null ? (
                                  <div className="rounded-md bg-slate-100 px-2 py-1.5 text-[11px] font-medium text-slate">
                                    Validating…
                                  </div>
                                ) : (
                                  <div
                                    className={cn(
                                      'rounded-md border-l-[3px] px-2 py-1.5',
                                      status === 'error' &&
                                        'border-l-danger bg-red-50/90',
                                      status === 'create' &&
                                        'border-l-emerald-500 bg-emerald-50/90',
                                      status === 'excluded' &&
                                        'border-l-amber-500 bg-amber-50/90',
                                      status === 'update' &&
                                        'border-l-sky-500 bg-sky-50/90',
                                      status === 'skip' &&
                                        'border-l-slate-400 bg-slate-100/90',
                                    )}
                                    title={statusDetail ?? undefined}
                                  >
                                    <p
                                      className={cn(
                                        'text-[11px] font-semibold tracking-wide',
                                        status === 'error' && 'text-danger',
                                        status === 'create' &&
                                          'text-emerald-800',
                                        status === 'excluded' &&
                                          'text-amber-900',
                                        status === 'update' && 'text-sky-900',
                                        status === 'skip' && 'text-slate-700',
                                      )}
                                    >
                                      {status === 'error'
                                        ? 'Needs fix'
                                        : status === 'create'
                                          ? 'Ready'
                                          : statusLabel(status)}
                                    </p>
                                    {statusDetail ? (
                                      <p
                                        className={cn(
                                          'mt-0.5 line-clamp-2 text-[11px] leading-snug',
                                          status === 'error'
                                            ? 'text-red-800/85'
                                            : 'text-navy/60',
                                        )}
                                      >
                                        {statusDetail}
                                      </p>
                                    ) : null}
                                  </div>
                                )}
                              </td>
                              <td className={cn(cellClass, 'min-w-[9rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[8rem]')}
                                  value={draft.memberName ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Name"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      memberName: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[12rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[11rem]')}
                                  value={draft.memberEmail ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Email"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      memberEmail: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[8rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[7rem]')}
                                  value={draft.clientName ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Client"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      clientName: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[8rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[7rem]')}
                                  value={draft.projectName ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Project"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      projectName: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[7rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[6rem]')}
                                  value={draft.taskName ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Task"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      taskName: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[12rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[11rem]')}
                                  value={draft.description ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Description"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      description: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[6.75rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[6rem]')}
                                  value={draft.startDate ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Start date"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      startDate: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[6.75rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[6rem]')}
                                  value={draft.endDate ?? ''}
                                  disabled={isRemoved}
                                  placeholder="End date"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      endDate: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[5.75rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[5rem]')}
                                  value={draft.startTime ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Start"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      startTime: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[5.75rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[5rem]')}
                                  value={draft.endTime ?? ''}
                                  disabled={isRemoved}
                                  placeholder="End"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      endTime: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[5.75rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[5rem]')}
                                  value={draft.durationH ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Duration"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      durationH: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[6rem]')}>
                                <Input
                                  className={cn(compactInput, 'min-w-[5rem]')}
                                  value={draft.durationDecimal ?? ''}
                                  disabled={isRemoved}
                                  placeholder="Decimal"
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      durationDecimal: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[6.5rem]')}>
                                <select
                                  className="w-full min-w-[5.5rem] rounded border border-navy/15 bg-card px-1.5 py-1 text-[13px] text-ink focus:border-coral focus:outline-none disabled:opacity-60"
                                  value={entryStatusValue}
                                  disabled={isRemoved}
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      approvalStatus: e.target.value,
                                    })
                                  }
                                >
                                  <option value="draft">draft</option>
                                  <option value="approved">approved</option>
                                </select>
                              </td>
                              <td
                                className={cn(
                                  cellClass,
                                  'whitespace-nowrap text-right',
                                )}
                              >
                                {isRemoved ? (
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => restoreRow(draft.rowKey)}
                                  >
                                    Restore
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => removeRow(draft.rowKey)}
                                  >
                                    Remove
                                  </Button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              ) : (
              <div
                className={cn(
                  kind === 'tickets'
                    ? 'relative min-h-0 flex-1 overflow-auto bg-card'
                    : 'overflow-x-auto',
                )}
              >
                {kind === 'tickets' ? (
                  <table className="w-full min-w-[72rem] border-separate border-spacing-0 text-left text-[13px]">
                    <thead>
                      <tr>
                        {(
                          [
                            ['Match', true],
                            ['Ticket ID', false],
                            ['Subject', false],
                            ['Client', false],
                            ['Project', false],
                            ['Type', false],
                            ['Status', false],
                            ['Priority', false],
                            ['Group', false],
                            ['Actions', false],
                          ] as const
                        ).map(([label, sticky]) => (
                          <th
                            key={label}
                            className={cn(
                              'sticky top-0 z-30 border-b border-navy/15 bg-[#ececf0] px-1.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-navy/70',
                              sticky &&
                                'left-0 z-40 border-r border-navy/15 shadow-[3px_0_6px_-2px_rgba(15,23,42,0.12)]',
                              label === 'Actions' && 'text-right',
                              label === 'Subject' && 'min-w-[11rem]',
                            )}
                          >
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {ticketsPreviewDrafts.map((draft) => {
                        const preview = previewByKey.get(draft.rowKey) as
                          | TicketImportRow
                          | undefined;
                        const isRemoved = Boolean(draft.excluded);
                        const isValidating =
                          !preview && previewLoading && !previewFailed;
                        const status: ImportRowStatus | null = isRemoved
                          ? 'excluded'
                          : preview
                            ? preview.status
                            : isValidating
                              ? null
                              : previewLoading
                                ? null
                                : 'error';
                        const reason = preview?.reason
                          ? preview.reason
                          : !preview &&
                              !previewLoading &&
                              !previewFailed &&
                              !isRemoved
                            ? 'Row was not returned by validation'
                            : undefined;
                        const statusDetail = reason;
                        const expanded = expandedTicketKeys.has(draft.rowKey);
                        const cellClass =
                          'border-b border-navy/[0.08] bg-card px-1.5 py-1 align-middle group-hover:bg-[#f0f0f3]';
                        const compactInput =
                          '!rounded !border-navy/15 !px-2 !py-1 text-[13px] leading-tight';
                        return (
                          <Fragment key={draft.rowKey}>
                            <tr
                              className={cn(
                                'group',
                                isRemoved && 'opacity-50',
                              )}
                            >
                              <td
                                className={cn(
                                  cellClass,
                                  'sticky left-0 z-20 w-[12rem] min-w-[12rem] max-w-[12rem] overflow-hidden border-r border-navy/15 shadow-[3px_0_6px_-2px_rgba(15,23,42,0.12)] group-hover:bg-[#f0f0f3]',
                                )}
                              >
                                {isValidating || status == null ? (
                                  <div className="rounded-md bg-slate-100 px-2 py-1.5 text-[11px] font-medium text-slate">
                                    Validating…
                                  </div>
                                ) : (
                                  <div
                                    className={cn(
                                      'rounded-md border-l-[3px] px-2 py-1.5',
                                      status === 'error' &&
                                        'border-l-danger bg-red-50/90',
                                      status === 'create' &&
                                        'border-l-emerald-500 bg-emerald-50/90',
                                      status === 'excluded' &&
                                        'border-l-amber-500 bg-amber-50/90',
                                      status === 'update' &&
                                        'border-l-sky-500 bg-sky-50/90',
                                      status === 'skip' &&
                                        'border-l-slate-400 bg-slate-100/90',
                                    )}
                                    title={statusDetail ?? undefined}
                                  >
                                    <p
                                      className={cn(
                                        'text-[11px] font-semibold tracking-wide',
                                        status === 'error' && 'text-danger',
                                        status === 'create' &&
                                          'text-emerald-800',
                                        status === 'excluded' &&
                                          'text-amber-900',
                                        status === 'update' && 'text-sky-900',
                                        status === 'skip' && 'text-slate-700',
                                      )}
                                    >
                                      {status === 'error'
                                        ? 'Needs fix'
                                        : status === 'create'
                                          ? 'Ready'
                                          : statusLabel(status)}
                                    </p>
                                    {statusDetail ? (
                                      <p
                                        className={cn(
                                          'mt-0.5 line-clamp-2 text-[11px] leading-snug',
                                          status === 'error'
                                            ? 'text-red-800/85'
                                            : 'text-navy/60',
                                        )}
                                      >
                                        {statusDetail}
                                      </p>
                                    ) : null}
                                  </div>
                                )}
                              </td>
                              <td className={cn(cellClass, 'min-w-[5.5rem]')}>
                                <CellInput
                                  className={cn(
                                    compactInput,
                                    'min-w-[5rem] font-medium',
                                  )}
                                  value={draft.reference ?? ''}
                                  disabled={isRemoved}
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      reference: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[11rem]')}>
                                <CellInput
                                  className={cn(compactInput, 'min-w-[10rem]')}
                                  value={draft.title ?? ''}
                                  disabled={isRemoved}
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      title: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[11rem]')}>
                                {(() => {
                                  const resolvedClientId =
                                    resolveImportClientId(
                                      draft.clientId,
                                      draft.clientName,
                                      preview?.matchedClientId,
                                      clients,
                                    );
                                  const clientLabel =
                                    clients.find(
                                      (c) => c.id === resolvedClientId,
                                    )?.name ??
                                    (draft.clientName?.trim() || null);
                                  return (
                                    <SearchableSelect
                                      value={resolvedClientId ?? ''}
                                      selectedLabel={clientLabel}
                                      loadOptions={loadClientOptions}
                                      loadKey={clientsLoadKey}
                                      disabled={
                                        isRemoved || !clientsLoadKey
                                      }
                                      allowClear
                                      clearLabel="Clear client"
                                      placeholder="Search clients…"
                                      aria-label="Client"
                                      className="min-w-[10rem]"
                                      onChange={(id, option) => {
                                        if (!id) {
                                          updateDraft(draft.rowKey, {
                                            clientId: null,
                                            clientName: '',
                                            projectId: null,
                                            projectName: '',
                                          });
                                          return;
                                        }
                                        updateDraft(draft.rowKey, {
                                          clientId: id,
                                          clientName:
                                            option?.label ??
                                            draft.clientName ??
                                            '',
                                          projectId: null,
                                          projectName: '',
                                        });
                                      }}
                                    />
                                  );
                                })()}
                              </td>
                              <td className={cn(cellClass, 'min-w-[11rem]')}>
                                {(() => {
                                  const clientKey = resolveImportClientId(
                                    draft.clientId,
                                    draft.clientName,
                                    preview?.matchedClientId,
                                    clients,
                                  );
                                  const projectOptions = clientKey
                                    ? projects.filter(
                                        (p) => p.clientId === clientKey,
                                      )
                                    : [];
                                  const nameKey = (
                                    draft.projectName ?? ''
                                  )
                                    .trim()
                                    .toLowerCase();
                                  const resolvedProjectId =
                                    draft.projectId ||
                                    preview?.matchedProjectId ||
                                    (nameKey
                                      ? (projectOptions.find(
                                          (p) =>
                                            p.name.trim().toLowerCase() ===
                                            nameKey,
                                        )?.id ?? null)
                                      : null);
                                  const projectLabel =
                                    projectOptions.find(
                                      (p) => p.id === resolvedProjectId,
                                    )?.name ??
                                    (draft.projectName?.trim() || null);
                                  return (
                                    <SearchableSelect
                                      value={resolvedProjectId ?? ''}
                                      selectedLabel={
                                        clientKey ? projectLabel : null
                                      }
                                      loadOptions={async () =>
                                        projectOptions.map((p) => ({
                                          id: p.id,
                                          label: p.name,
                                        }))
                                      }
                                      loadKey={clientKey ?? ''}
                                      disabled={isRemoved || !clientKey}
                                      allowClear
                                      clearLabel="Clear project"
                                      placeholder={
                                        clientKey
                                          ? 'Search projects…'
                                          : 'Select a client first'
                                      }
                                      aria-label="Project"
                                      className="min-w-[10rem]"
                                      onChange={(id, option) => {
                                        if (!id) {
                                          updateDraft(draft.rowKey, {
                                            projectId: null,
                                            projectName: '',
                                          });
                                          return;
                                        }
                                        updateDraft(draft.rowKey, {
                                          projectId: id,
                                          projectName:
                                            option?.label ??
                                            draft.projectName ??
                                            '',
                                        });
                                      }}
                                    />
                                  );
                                })()}
                              </td>
                              <td className={cn(cellClass, 'min-w-[6rem]')}>
                                <CellInput
                                  className={compactInput}
                                  value={draft.ticketType ?? ''}
                                  disabled={isRemoved}
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      ticketType: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[6.5rem]')}>
                                <CellInput
                                  className={compactInput}
                                  value={draft.ticketStatus ?? ''}
                                  disabled={isRemoved}
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      ticketStatus: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[5rem]')}>
                                <CellInput
                                  className={compactInput}
                                  value={draft.priority ?? ''}
                                  disabled={isRemoved}
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      priority: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td className={cn(cellClass, 'min-w-[7rem]')}>
                                <CellInput
                                  className={compactInput}
                                  value={draft.groupName ?? ''}
                                  disabled={isRemoved}
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      groupName: e.target.value,
                                    })
                                  }
                                />
                              </td>
                              <td
                                className={cn(
                                  cellClass,
                                  'min-w-[7.5rem] text-right',
                                )}
                              >
                                <div className="flex flex-wrap justify-end gap-0.5">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() =>
                                      toggleTicketExpand(draft.rowKey)
                                    }
                                  >
                                    {expanded ? 'Less' : 'More'}
                                  </Button>
                                  {isRemoved ? (
                                    <Button
                                      type="button"
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => restoreRow(draft.rowKey)}
                                    >
                                      Restore
                                    </Button>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="secondary"
                                      size="sm"
                                      onClick={() => removeRow(draft.rowKey)}
                                    >
                                      Remove
                                    </Button>
                                  )}
                                </div>
                              </td>
                            </tr>
                            {expanded ? (
                              <tr
                                className={cn(
                                  'group',
                                  isRemoved && 'opacity-50',
                                )}
                              >
                                <td
                                  colSpan={10}
                                  className="border-b border-navy/[0.08] bg-[#f7f7f8] px-4 py-3.5"
                                >
                                  <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-wide text-navy/45">
                                    Extra fields
                                  </p>
                                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                    {(() => {
                                      const typeKey = (
                                        draft.ticketType ?? ''
                                      )
                                        .trim()
                                        .toLowerCase();
                                      const isCr =
                                        typeKey === 'change' ||
                                        typeKey === 'change request' ||
                                        typeKey === 'change_request';
                                      if (!isCr) return null;
                                      return (
                                        <>
                                          <EditField
                                            label="CR Approval"
                                            value={draft.crApprovalStatus}
                                            disabled={isRemoved}
                                            onChange={(v) =>
                                              updateDraft(draft.rowKey, {
                                                crApprovalStatus: v,
                                              })
                                            }
                                          />
                                          <EditField
                                            label="CR Value"
                                            value={draft.crValue}
                                            disabled={isRemoved}
                                            onChange={(v) =>
                                              updateDraft(draft.rowKey, {
                                                crValue: v,
                                              })
                                            }
                                          />
                                          <p className="text-xs text-slate sm:col-span-2 lg:col-span-1">
                                            Currency comes from the client (or
                                            organisation default) — not from the
                                            sheet.
                                          </p>
                                        </>
                                      );
                                    })()}
                                    <EditField
                                      label="Ticket priority"
                                      value={draft.ticketPriority}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          ticketPriority: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Agent"
                                      value={draft.agentName}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          agentName: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Internal agent"
                                      value={draft.internalAgentName}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          internalAgentName: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Source"
                                      value={draft.source}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          source: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Workstream"
                                      value={draft.workstream}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          workstream: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Tags"
                                      value={draft.tags}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, { tags: v })
                                      }
                                    />
                                    <EditField
                                      label="Created"
                                      value={draft.openedAt}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          openedAt: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Due"
                                      value={draft.dueAt}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, { dueAt: v })
                                      }
                                    />
                                    <EditField
                                      label="Resolved"
                                      value={draft.resolvedAt}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          resolvedAt: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Closed"
                                      value={draft.closedAt}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          closedAt: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Initial response"
                                      value={draft.initialResponseAt}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          initialResponseAt: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="First response"
                                      value={draft.firstResponseDuration}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          firstResponseDuration: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Resolution"
                                      value={draft.resolutionDuration}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          resolutionDuration: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Full name"
                                      value={draft.contactName}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          contactName: v,
                                        })
                                      }
                                    />
                                    <EditField
                                      label="Contact email"
                                      value={draft.contactEmail}
                                      disabled={isRemoved}
                                      onChange={(v) =>
                                        updateDraft(draft.rowKey, {
                                          contactEmail: v,
                                        })
                                      }
                                    />
                                  </div>
                                </td>
                              </tr>
                            ) : null}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                ) : kind === 'leave' ? (
                  <div>
                  <table className="w-full table-fixed border-collapse text-left text-sm">
                    <colgroup>
                      <col className="w-[22%]" />
                      <col className="w-[22%]" />
                      <col className="w-[34%]" />
                      <col className="w-[12%]" />
                      <col className="w-[10%]" />
                    </colgroup>
                    <thead>
                      <tr className="border-b border-navy/15">
                        <th className="px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                          Status
                        </th>
                        <th className="px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                          Name
                        </th>
                        <th className="px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                          Email
                        </th>
                        <th className="px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                          Days
                        </th>
                        <th className="px-3 py-2.5 text-right text-xs font-medium uppercase tracking-wide text-navy/55">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {leavePreviewDrafts.map((draft) => {
                        const preview = previewByKey.get(draft.rowKey) as
                          | LeaveImportRow
                          | undefined;
                        const status = preview?.status ?? 'error';
                        const reason = preview?.reason;
                        const matchHint = preview?.matchedMemberName
                          ? `Matched: ${preview.matchedMemberName}${
                              preview.currentLeaveDays != null
                                ? ` · now ${preview.currentLeaveDays}d`
                                : ''
                            }`
                          : null;
                        const statusDetail = reason || matchHint;
                        const isRemoved = Boolean(draft.excluded);
                        return (
                          <tr
                            key={draft.rowKey}
                            className={cn(
                              'border-b border-navy/[0.08] align-middle transition-colors hover:bg-navy/[0.03]',
                              isRemoved && 'opacity-50',
                            )}
                          >
                            <td className="px-3 py-2.5 text-navy">
                              <span
                                className={cn(
                                  'inline-flex rounded border px-2 py-0.5 text-xs font-medium',
                                  statusTone(status),
                                )}
                                title={statusDetail ?? undefined}
                              >
                                {statusLabel(status)}
                              </span>
                              {statusDetail ? (
                                <p
                                  className="mt-1 truncate text-xs text-slate"
                                  title={statusDetail}
                                >
                                  {statusDetail}
                                </p>
                              ) : null}
                            </td>
                            <td className="px-3 py-2.5">
                              <Input
                                className="w-full py-1.5"
                                value={draft.memberName ?? ''}
                                disabled={isRemoved}
                                onChange={(e) =>
                                  updateDraft(draft.rowKey, {
                                    memberName: e.target.value,
                                  })
                                }
                              />
                            </td>
                            <td className="px-3 py-2.5">
                              <Input
                                className="w-full py-1.5"
                                value={draft.memberEmail ?? ''}
                                disabled={isRemoved}
                                onChange={(e) =>
                                  updateDraft(draft.rowKey, {
                                    memberEmail: e.target.value,
                                  })
                                }
                              />
                            </td>
                            <td className="px-3 py-2.5">
                              <Input
                                className="w-full py-1.5"
                                type="text"
                                inputMode="decimal"
                                value={draft.leaveDays ?? ''}
                                disabled={isRemoved}
                                onChange={(e) =>
                                  updateDraft(draft.rowKey, {
                                    leaveDays: e.target.value,
                                  })
                                }
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2.5 text-right">
                              {isRemoved ? (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => restoreRow(draft.rowKey)}
                                >
                                  Restore
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => removeRow(draft.rowKey)}
                                >
                                  Remove
                                </Button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <p className="mt-2 text-xs text-slate">
                    Leave days: whole or half days (0, 0.5, 1, …).
                  </p>
                  <Pagination
                    page={leavePreviewPage}
                    totalPages={leavePreviewTotalPages}
                    total={drafts.length}
                    pageSize={LEAVE_PREVIEW_PAGE_SIZE}
                    onPageChange={setLeavePreviewPage}
                    className="mt-2"
                  />
                  </div>
                ) : (
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-navy/15">
                      <th className="whitespace-nowrap px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                        Status
                      </th>
                      <th className="whitespace-nowrap px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                        {kind === 'clients' ? 'Client name' : 'Client'}
                      </th>
                      {kind !== 'clients' ? (
                        <th className="whitespace-nowrap px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                          Project
                        </th>
                      ) : null}
                      {kind === 'tasks' ? (
                        <th className="whitespace-nowrap px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                          Task
                        </th>
                      ) : null}
                      {kind === 'projects' || kind === 'tasks' ? (
                        <th className="whitespace-nowrap px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                          Link to client
                        </th>
                      ) : null}
                      {kind === 'tasks' ? (
                        <th className="whitespace-nowrap px-3 py-2.5 text-xs font-medium uppercase tracking-wide text-navy/55">
                          Link to project
                        </th>
                      ) : null}
                      <th className="w-full whitespace-nowrap px-3 py-2.5 text-right text-xs font-medium uppercase tracking-wide text-navy/55">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {drafts.map((draft) => {
                      const preview = previewByKey.get(draft.rowKey);
                      const status = preview?.status ?? 'error';
                      const reason = preview?.reason;
                      const isRemoved = Boolean(draft.excluded);
                      const fieldWidth = kind === 'tasks' ? 'w-36' : 'w-44';
                      const linkWidth = kind === 'tasks' ? 'w-44' : 'w-52';

                      return (
                        <tr
                          key={draft.rowKey}
                          className={cn(
                            'border-b border-navy/[0.08] align-middle transition-colors hover:bg-navy/[0.03]',
                            isRemoved && 'opacity-50',
                          )}
                        >
                          <td className="px-3 py-2.5 text-navy">
                            <span
                              className={cn(
                                'inline-flex rounded border px-2 py-0.5 text-xs font-medium',
                                statusTone(status),
                              )}
                            >
                              {statusLabel(status)}
                            </span>
                            {reason ? (
                              <p className="mt-1 max-w-[11rem] text-xs text-slate">
                                {reason}
                              </p>
                            ) : null}
                          </td>

                          <td className="px-3 py-2.5">
                            <div className={fieldWidth}>
                              <Input
                                className="py-1.5"
                                value={draft.clientName ?? ''}
                                disabled={isRemoved}
                                onChange={(e) =>
                                  updateDraft(draft.rowKey, {
                                    clientName: e.target.value,
                                    clientId: null,
                                    createClient: false,
                                    projectId: null,
                                    createProject: false,
                                  })
                                }
                              />
                            </div>
                          </td>

                          {kind !== 'clients' ? (
                            <td className="px-3 py-2.5">
                              <div className={fieldWidth}>
                                <Input
                                  className="py-1.5"
                                  value={draft.projectName ?? ''}
                                  disabled={isRemoved}
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      projectName: e.target.value,
                                      projectId: null,
                                      createProject: false,
                                    })
                                  }
                                />
                              </div>
                            </td>
                          ) : null}

                          {kind === 'tasks' ? (
                            <td className="px-3 py-2.5">
                              <div className={fieldWidth}>
                                <Input
                                  className="py-1.5"
                                  value={draft.taskName ?? ''}
                                  disabled={isRemoved}
                                  onChange={(e) =>
                                    updateDraft(draft.rowKey, {
                                      taskName: e.target.value,
                                    })
                                  }
                                />
                              </div>
                            </td>
                          ) : null}

                          {kind === 'projects' || kind === 'tasks' ? (
                            <td className="px-3 py-2.5">
                              <div className={linkWidth}>
                                <Select
                                  className="py-1"
                                  disabled={isRemoved}
                                  value={
                                    draft.createClient
                                      ? '__create__'
                                      : (draft.clientId ?? '')
                                  }
                                  onChange={(e) => {
                                    const value = e.target.value;
                                    if (value === '__create__') {
                                      updateDraft(draft.rowKey, {
                                        clientId: null,
                                        createClient: true,
                                        projectId: null,
                                        createProject: false,
                                      });
                                    } else if (!value) {
                                      updateDraft(draft.rowKey, {
                                        clientId: null,
                                        createClient: false,
                                        projectId: null,
                                        createProject: false,
                                      });
                                    } else {
                                      const c = clients.find(
                                        (x) => x.id === value,
                                      );
                                      updateDraft(draft.rowKey, {
                                        clientId: value,
                                        clientName:
                                          c?.name ?? draft.clientName,
                                        createClient: false,
                                        projectId: null,
                                        createProject: false,
                                      });
                                    }
                                  }}
                                >
                                  <option value="">Match by name…</option>
                                  {clients.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      Use existing: {c.name}
                                    </option>
                                  ))}
                                  {canCreateClient ? (
                                    <option value="__create__">
                                      Create this client too
                                    </option>
                                  ) : null}
                                </Select>
                              </div>
                              {draft.createClient ? (
                                <p className="mt-1 text-xs text-emerald-700">
                                  Will create client
                                </p>
                              ) : null}
                            </td>
                          ) : null}

                          {kind === 'tasks' ? (
                            <td className="px-3 py-2.5">
                              <div className={linkWidth}>
                                <Select
                                  className="py-1"
                                  disabled={isRemoved}
                                  value={
                                    draft.createProject
                                      ? '__create__'
                                      : (draft.projectId ?? '')
                                  }
                                  onChange={(e) => {
                                    const value = e.target.value;
                                    if (value === '__create__') {
                                      updateDraft(draft.rowKey, {
                                        projectId: null,
                                        createProject: true,
                                      });
                                    } else if (!value) {
                                      updateDraft(draft.rowKey, {
                                        projectId: null,
                                        createProject: false,
                                      });
                                    } else {
                                      const p = projects.find(
                                        (x) => x.id === value,
                                      );
                                      updateDraft(draft.rowKey, {
                                        projectId: value,
                                        projectName:
                                          p?.name ?? draft.projectName,
                                        clientId:
                                          p?.clientId ?? draft.clientId,
                                        clientName:
                                          p?.clientName ?? draft.clientName,
                                        createProject: false,
                                        createClient: false,
                                      });
                                    }
                                  }}
                                >
                                  <option value="">
                                    Match project by name…
                                  </option>
                                  {projects
                                    .filter((p) =>
                                      draft.clientId
                                        ? p.clientId === draft.clientId
                                        : true,
                                    )
                                    .map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {p.name} ({p.clientName})
                                      </option>
                                    ))}
                                  {canCreateProject ? (
                                    <option value="__create__">
                                      Create this project too
                                    </option>
                                  ) : null}
                                </Select>
                              </div>
                              {draft.createProject ? (
                                <p className="mt-1 text-xs text-emerald-700">
                                  Will create project
                                </p>
                              ) : null}
                            </td>
                          ) : null}

                          <td className="w-full whitespace-nowrap px-3 py-2.5 text-right">
                            {isRemoved ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => restoreRow(draft.rowKey)}
                              >
                                Restore
                              </Button>
                            ) : (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => removeRow(draft.rowKey)}
                              >
                                Remove
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                )}
              </div>
              )}
            </div>
          ) : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmOpen}
        title={
          kind === 'leave'
            ? `Import leave for ${writableCount} ${writableCount === 1 ? 'person' : 'people'}?`
            : `Import ${writableCount} ${KIND_LABEL[kind].toLowerCase()}?`
        }
        description={
          kind === 'tickets'
            ? `${summary.create} will be created, ${summary.update ?? 0} updated, ${summary.skip} skipped, ${summary.error} errored (errored rows are not imported).`
            : kind === 'leave'
              ? `${summary.update} will be updated for ${yearMonth ? formatDisplayYearMonth(yearMonth) : 'the selected month'}, ${summary.skip} skipped, ${summary.error} errored (errored rows are not imported).`
              : kind === 'time'
                ? `${summary.create} will be created. Import is only allowed when there are no errors.`
                : `${summary.create} will be created, ${summary.skip} skipped, ${summary.error} errored (errored rows are not imported).`
        }
        confirmLabel="Import"
        loading={committing}
        onConfirm={() => {
          void handleCommit();
        }}
        onCancel={() => {
          if (!committing) setConfirmOpen(false);
        }}
      />
    </>
  );
}
