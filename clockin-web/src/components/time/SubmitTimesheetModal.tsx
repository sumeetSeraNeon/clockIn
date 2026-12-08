'use client';

import { useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/common/Modal';
import { Button } from '@/components/ui/Button';
import { api } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import { getErrorMessage } from '@/lib/get-error-message';
import { formatDisplayDate, formatDisplayDateRange } from '@/lib/date-range';
import { formatHoursMinutes } from '@/lib/format-duration';
import {
  buildSubmitBody,
  skippedReasonLabel,
  submitScopeLabel,
  type SubmitPreviewResponse,
  type SubmitScope,
  type SubmitTimesheetContext,
} from '@/lib/submit-timesheet';

type SubmitTimesheetModalProps = {
  open: boolean;
  context: SubmitTimesheetContext | null;
  loading?: boolean;
  onClose: () => void;
  onConfirm: (ctx: SubmitTimesheetContext) => Promise<void>;
};

const SCOPE_OPTIONS: Array<{
  value: SubmitScope;
  label: string;
  hint: string;
}> = [
  {
    value: 'entry',
    label: 'This entry',
    hint: 'Only the selected time slot',
  },
  {
    value: 'day',
    label: 'This day',
    hint: 'All drafts on the selected day',
  },
  {
    value: 'task',
    label: 'This task',
    hint: 'Drafts on this task only',
  },
  {
    value: 'project',
    label: 'This project',
    hint: 'Drafts on this project, including no-task rows',
  },
  {
    value: 'client',
    label: 'This client',
    hint: 'Drafts across this client’s projects',
  },
  {
    value: 'range',
    label: 'Current period',
    hint: 'Everything in the timesheet view range',
  },
  {
    value: 'pendingAll',
    label: 'Everything pending',
    hint: 'All eligible drafts through today',
  },
];

export function SubmitTimesheetModal({
  open,
  context,
  loading = false,
  onClose,
  onConfirm,
}: SubmitTimesheetModalProps) {
  const [scopeOverride, setScopeOverride] = useState<SubmitScope | null>(null);
  const [preview, setPreview] = useState<SubmitPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const scope = scopeOverride ?? context?.scope ?? 'range';

  const activeContext = useMemo((): SubmitTimesheetContext | null => {
    if (!context) return null;
    return { ...context, scope };
  }, [context, scope]);

  useEffect(() => {
    if (!open) {
      setScopeOverride(null);
      return;
    }
    setScopeOverride(null);
  }, [open, context]);

  useEffect(() => {
    if (!open || !activeContext) {
      setPreview(null);
      setPreviewError(null);
      return;
    }

    let cancelled = false;
    async function load() {
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const body = buildSubmitBody(activeContext!);
        if (
          !body.pendingAll &&
          (!body.periodStart || !body.periodEnd) &&
          !(body.entryIds && body.entryIds.length > 0)
        ) {
          if (!cancelled) {
            setPreview(null);
            setPreviewError('Pick a date range or scope before submitting.');
          }
          return;
        }
        const result = await api<SubmitPreviewResponse>(
          '/timesheets/submit-preview',
          { method: 'POST', body },
        );
        if (!cancelled) setPreview(result);
      } catch (err) {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(
            getErrorMessage(err, 'Could not load submit summary'),
          );
        }
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [open, activeContext]);

  const availableScopes = useMemo(() => {
    if (!context) return SCOPE_OPTIONS;
    return SCOPE_OPTIONS.filter((opt) => {
      if (opt.value === 'entry') {
        return Boolean(context.entryId || context.entryIds?.length);
      }
      if (opt.value === 'task') return Boolean(context.taskId);
      if (opt.value === 'project') return Boolean(context.projectId);
      if (opt.value === 'client') return Boolean(context.clientId);
      if (opt.value === 'day') {
        return Boolean(
          context.periodStart &&
            context.periodEnd &&
            context.periodStart === context.periodEnd,
        );
      }
      if (opt.value === 'range') {
        return Boolean(context.periodStart && context.periodEnd);
      }
      return true;
    });
  }, [context]);

  const contextLabel = context
    ? submitScopeLabel({ ...context, scope })
    : null;

  return (
    <Modal
      open={open && Boolean(context)}
      title="Submit time"
      description="Only draft and rejected entries are included. Already-submitted lines stay as they are. Locked dates are skipped."
      onClose={() => {
        if (!loading) onClose();
      }}
      size="lg"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={loading}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={
              loading ||
              previewLoading ||
              !preview?.canSubmit ||
              Boolean(previewError)
            }
            loading={loading}
            onClick={() => {
              if (!activeContext) return;
              void onConfirm(activeContext);
            }}
          >
            Submit
          </Button>
        </div>
      }
    >
      {context ? (
        <div className="space-y-5">
          {contextLabel ? (
            <p className="text-sm text-slate">
              Submitting:{' '}
              <span className="font-medium text-ink">{contextLabel}</span>
            </p>
          ) : null}

          <fieldset className="space-y-2" disabled={loading || previewLoading}>
            <legend className="text-sm font-medium text-ink">Scope</legend>
            <div className="space-y-2">
              {availableScopes.map((opt) => {
                const selected = scope === opt.value;
                return (
                  <label
                    key={opt.value}
                    className={cn(
                      'flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition',
                      selected
                        ? 'border-coral/50 bg-coral-tint/40 ring-1 ring-coral/25'
                        : 'border-border/70 bg-card hover:border-coral/30 hover:bg-coral-tint/20',
                    )}
                  >
                    <input
                      type="radio"
                      name="submit-scope"
                      className="mt-1 accent-coral"
                      checked={selected}
                      onChange={() => setScopeOverride(opt.value)}
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-ink">
                        {opt.label}
                      </span>
                      <span className="mt-0.5 block text-xs text-slate">
                        {opt.hint}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {previewLoading ? (
            <p className="text-sm text-slate">Loading summary…</p>
          ) : previewError ? (
            <p className="text-sm text-danger">{previewError}</p>
          ) : preview ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-border/70 bg-muted/25 px-4 py-4">
                <p className="text-2xl font-semibold tabular-nums tracking-tight text-navy">
                  {formatHoursMinutes(preview.minutes)}
                </p>
                <p className="mt-1 text-sm text-ink">
                  <span className="font-medium tabular-nums">
                    {preview.entryCount}
                  </span>{' '}
                  {preview.entryCount === 1 ? 'entry' : 'entries'}
                </p>
                <p className="mt-1 text-xs text-slate">
                  {preview.rangeStart === preview.rangeEnd
                    ? formatDisplayDate(preview.rangeStart)
                    : formatDisplayDateRange(
                        preview.rangeStart,
                        preview.rangeEnd,
                      )}
                </p>
                {preview.runningCount > 0 ? (
                  <p className="mt-2 text-xs font-medium text-danger">
                    Stop the running timer before submitting.
                  </p>
                ) : null}
              </div>

              {preview.groups.length > 0 ? (
                <div className="max-h-64 overflow-y-auto rounded-xl border border-border/60">
                  {preview.groups.map((client) => (
                    <div
                      key={client.clientId ?? 'none'}
                      className="border-b border-border/50 last:border-b-0"
                    >
                      <div className="flex items-center justify-between gap-3 bg-navy/[0.04] px-3 py-2">
                        <p className="truncate text-sm font-semibold text-navy">
                          {client.clientName}
                        </p>
                        <p className="shrink-0 text-sm font-semibold tabular-nums text-navy">
                          {formatHoursMinutes(client.minutes)}
                        </p>
                      </div>
                      <ul>
                        {client.projects.map((project) => (
                          <li key={project.projectId ?? 'none'}>
                            <div className="flex items-center justify-between gap-3 px-3 py-1.5 pl-4">
                              <p className="truncate text-sm text-ink">
                                {project.projectName}
                              </p>
                              <p className="shrink-0 text-sm tabular-nums text-slate">
                                {formatHoursMinutes(project.minutes)}
                              </p>
                            </div>
                            <ul>
                              {project.tasks.map((task) => (
                                <li
                                  key={task.taskId ?? 'none'}
                                  className="flex items-center justify-between gap-3 px-3 py-1 pl-7 text-xs text-slate"
                                >
                                  <p className="truncate">
                                    {task.taskName}
                                    <span className="text-slate/70">
                                      {' '}
                                      · {task.entryCount}{' '}
                                      {task.entryCount === 1
                                        ? 'entry'
                                        : 'entries'}
                                    </span>
                                  </p>
                                  <p className="shrink-0 tabular-nums">
                                    {formatHoursMinutes(task.minutes)}
                                  </p>
                                </li>
                              ))}
                            </ul>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-sm text-slate">
                  Nothing eligible to submit for this scope.
                </p>
              )}

              {preview.skipped.length > 0 ? (
                <div className="rounded-lg border border-amber-200/80 bg-amber-50/60 px-3 py-2 text-xs text-amber-950">
                  <p className="font-medium">Skipped</p>
                  <ul className="mt-1 space-y-0.5">
                    {preview.skipped.map((row) => (
                      <li key={`${row.reason}-${row.dates.join(',')}`}>
                        {skippedReasonLabel(row.reason)}
                        {row.count > 0 ? ` · ${row.count}` : ''}
                        {row.dates.length > 0
                          ? ` (${row.dates.slice(0, 5).join(', ')}${
                              row.dates.length > 5 ? '…' : ''
                            })`
                          : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
