'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { TimerBar } from '@/components/time/TimerBar';
import {
  AddTimeForm,
  durationMinutesFromAddValues,
  isoRangeFromAddValues,
  type AddTimeValues,
} from '@/components/time/AddTimeForm';
import { DayHourSlots } from '@/components/time/DayHourSlots';
import { PeriodDayCalendar } from '@/components/time/PeriodDayCalendar';
import {
  TimesheetPanel,
  type TimesheetMode,
  type TimesheetSubmitScopeRequest,
} from '@/components/time/TimesheetPanel';
import { SubmitTimesheetModal } from '@/components/time/SubmitTimesheetModal';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { Modal } from '@/components/common/Modal';
import { PageHeader } from '@/components/common/PageHeader';
import { ListSkeleton } from '@/components/common/Skeleton';
import { useToast } from '@/components/common/Toast';
import { ImportModal } from '@/components/import/ImportModal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { api } from '@/lib/api-client';
import { fetchAllPages } from '@/lib/fetch-all-pages';
import {
  adjacentYearMonth,
  dateParamsInRange,
  dateParamsInYearMonth,
  formatDisplayDate,
  formatDisplayDateRange,
  formatDisplayYearMonth,
  formatWeekLabel,
  toDateParam,
  weekdayShort,
  weekDayParams,
  weekRange,
  yearMonthFromDateParam,
  yearMonthsInRange,
} from '@/lib/date-range';
import { suggestNextRange } from '@/lib/day-hour-slots';
import { getErrorMessage } from '@/lib/get-error-message';
import { formatHoursMinutes } from '@/lib/format-duration';
import { wallIsoNowOnDate } from '@/lib/wall-clock';
import {
  findRunningEntry,
  useTimeEntries,
} from '@/lib/use-time-entries';
import {
  buildSubmitBody,
  type SubmitPreviewResponse,
  type SubmitTimesheetContext,
} from '@/lib/submit-timesheet';
import { usePermissions } from '@/lib/use-permissions';
import { useAuth } from '@/lib/auth-context';
import type {
  CreateTimeEntryInput,
  Project,
  Task,
  TimeEntry,
  TimesheetMineResponse,
  UpdateTimeEntryInput,
  UpdateTimeLineInput,
} from '@/types/api';

type ModalKind =
  | {
      type: 'add-time';
      taskId?: string;
      entryDate?: string;
      startTime?: string;
      endTime?: string;
      ticketId?: string;
      projectId?: string;
      clientId?: string;
    }
  | { type: 'edit-entry'; entry: TimeEntry }
  | null;

/** Pending confirm for stop timer (submit uses SubmitTimesheetModal). */
type ConfirmAction = { kind: 'stop-timer' };

/**
 * Timesheet — day/week submission sheet (timer + nested entries). Calendar is /calendar.
 */
function TimePageInner() {
  const toast = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { me } = useAuth();
  const { can } = usePermissions();
  const canEdit = can('time_entry', 'edit');
  const canImportTime =
    me?.highestRole === 'owner' || me?.highestRole === 'admin';
  const myMembershipId = me?.membership?.id ?? null;

  const today = toDateParam(new Date());
  const [mode, setMode] = useState<TimesheetMode>('day');
  /** Anchor for week navigation — independent of calendar. */
  const [weekAnchor, setWeekAnchor] = useState(() => new Date());
  const initialWeek = weekRange();
  const [customFrom, setCustomFrom] = useState(() =>
    toDateParam(initialWeek.from),
  );
  const [customTo, setCustomTo] = useState(() => toDateParam(initialWeek.to));
  /** Selected day for the horizontal slot bar (week/period). */
  const [slotDay, setSlotDay] = useState(() => toDateParam(new Date()));
  /** Tree focus: full range vs one day (YYYY-MM-DD). */
  const [panelFocus, setPanelFocus] = useState<'range' | string>('range');
  /** Period mode: which calendar month’s day chips to show (YYYY-MM). */
  const [periodChipMonth, setPeriodChipMonth] = useState(() =>
    yearMonthFromDateParam(toDateParam(new Date())),
  );

  const [modal, setModal] = useState<ModalKind>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [deleting, setDeleting] = useState<TimeEntry | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );
  const [submitContext, setSubmitContext] =
    useState<SubmitTimesheetContext | null>(null);

  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [weekSheet, setWeekSheet] = useState<TimesheetMineResponse | null>(
    null,
  );
  const [daySheet, setDaySheet] = useState<TimesheetMineResponse | null>(null);
  const [customSheet, setCustomSheet] =
    useState<TimesheetMineResponse | null>(null);
  const [submittingPeriod, setSubmittingPeriod] = useState(false);

  const weekLocked = Boolean(weekSheet?.locked);
  const dayLocked = Boolean(daySheet?.locked);
  const customLocked = Boolean(customSheet?.locked);

  const weekDays = useMemo(() => weekDayParams(weekAnchor), [weekAnchor]);
  const weekFrom = weekDays[0];
  const weekTo = weekDays[6];
  const weekBounds = useMemo(() => weekRange(weekAnchor), [weekAnchor]);
  const isCurrentWeek =
    weekFrom === weekDayParams(new Date())[0] &&
    weekTo === weekDayParams(new Date())[6];

  const customRange = useMemo(() => {
    let from = customFrom;
    let to = customTo;
    if (from > to) {
      const swap = from;
      from = to;
      to = swap;
    }
    return { from, to };
  }, [customFrom, customTo]);

  const periodFrom =
    mode === 'day'
      ? today
      : mode === 'week'
        ? weekFrom
        : customRange.from;
  const periodTo =
    mode === 'day' ? today : mode === 'week' ? weekTo : customRange.to;

  const {
    data: periodEntries,
    total: periodTotal,
    loading,
    error,
    reload: reloadPeriod,
  } = useTimeEntries({
    dateFrom: periodFrom,
    dateTo: periodTo,
    pageSize: 100,
  });

  const {
    data: todayEntries,
    total: todayTotal,
    reload: reloadToday,
  } = useTimeEntries({
    dateFrom: today,
    dateTo: today,
    pageSize: 100,
  });

  // FIX 4 — always load current week for weekly total (even in Day mode)
  const {
    data: weekEntries,
    total: weekTotal,
    reload: reloadWeek,
  } = useTimeEntries({
    dateFrom: weekFrom,
    dateTo: weekTo,
    pageSize: 100,
  });

  const entriesPossiblyIncomplete =
    (!loading && periodTotal > periodEntries.length) ||
    todayTotal > todayEntries.length ||
    weekTotal > weekEntries.length;

  const running =
    findRunningEntry(todayEntries) ??
    findRunningEntry(periodEntries) ??
    findRunningEntry(weekEntries);
  const runningTaskId = running?.timeLines?.[0]?.taskId ?? null;

  const [pendingTrackTaskId, setPendingTrackTaskId] = useState<string | null>(
    null,
  );

  useEffect(() => {
    const add = searchParams.get('add');
    const taskId = searchParams.get('taskId') ?? undefined;
    const ticketId = searchParams.get('ticketId') ?? undefined;
    const projectId = searchParams.get('projectId') ?? undefined;
    const clientId = searchParams.get('clientId') ?? undefined;
    if (!taskId && add !== '1' && !ticketId && !projectId) return;
    if (!canEdit) return;

    if (add === '1' || ticketId) {
      setModal({
        type: 'add-time',
        taskId,
        ticketId,
        projectId,
        clientId,
      });
      router.replace('/time', { scroll: false });
      return;
    }

    if (projectId && !taskId) {
      setModal({
        type: 'add-time',
        projectId,
        clientId,
      });
      router.replace('/time', { scroll: false });
      return;
    }

    if (taskId) {
      if (me?.organisation?.timersEnabled === true) {
        setPendingTrackTaskId(taskId);
      } else {
        setModal({ type: 'add-time', taskId, projectId, clientId });
      }
      router.replace('/time', { scroll: false });
    }
  }, [searchParams, canEdit, router, me?.organisation?.timersEnabled]);

  useEffect(() => {
    let cancelled = false;
    async function loadLookups() {
      if (!myMembershipId) return;

      try {
        // FIX 1 (refine) — tasks on any project the member is on (API taskWhere)
        const taskParams = new URLSearchParams({
          status: 'open',
        });
        const tasksRes = await fetchAllPages<Task>('/tasks', taskParams);
        if (!cancelled) {
          setTasks(tasksRes);
        }
      } catch {
        if (!cancelled) setTasks([]);
      }

      try {
        const projectsRes = await fetchAllPages<Project>(
          '/projects',
          new URLSearchParams({ status: 'active' }),
        );
        if (!cancelled) setProjects(projectsRes);
      } catch {
        if (!cancelled) setProjects([]);
      }
    }
    void loadLookups();
    return () => {
      cancelled = true;
    };
  }, [myMembershipId]);

  const projectsById = useMemo(() => {
    const map = new Map<string, Project>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const refresh = useCallback(() => {
    reloadPeriod();
    reloadToday();
    reloadWeek();
  }, [reloadPeriod, reloadToday, reloadWeek]);

  const loadWeekSheet = useCallback(async () => {
    if (!canEdit) {
      setWeekSheet(null);
      return;
    }
    try {
      const params = new URLSearchParams({
        periodStart: weekFrom,
        periodEnd: weekTo,
      });
      const res = await api<TimesheetMineResponse>(
        `/timesheets/me?${params.toString()}`,
      );
      setWeekSheet(res);
    } catch {
      setWeekSheet(null);
    }
  }, [canEdit, weekFrom, weekTo]);

  const loadDaySheet = useCallback(async () => {
    if (!canEdit) {
      setDaySheet(null);
      return;
    }
    try {
      const params = new URLSearchParams({
        periodStart: today,
        periodEnd: today,
      });
      const res = await api<TimesheetMineResponse>(
        `/timesheets/me?${params.toString()}`,
      );
      setDaySheet(res);
    } catch {
      setDaySheet(null);
    }
  }, [canEdit, today]);

  const loadCustomSheet = useCallback(async () => {
    if (!canEdit) {
      setCustomSheet(null);
      return;
    }
    try {
      const params = new URLSearchParams({
        periodStart: customRange.from,
        periodEnd: customRange.to,
      });
      const res = await api<TimesheetMineResponse>(
        `/timesheets/me?${params.toString()}`,
      );
      setCustomSheet(res);
    } catch {
      setCustomSheet(null);
    }
  }, [canEdit, customRange.from, customRange.to]);

  useEffect(() => {
    void loadWeekSheet();
  }, [loadWeekSheet, periodEntries, mode]);

  useEffect(() => {
    void loadDaySheet();
  }, [loadDaySheet, todayEntries]);

  useEffect(() => {
    if (mode !== 'period') return;
    void loadCustomSheet();
  }, [loadCustomSheet, periodEntries, mode]);

  function shiftWeek(delta: number) {
    setWeekAnchor((prev) => {
      const next = new Date(prev);
      next.setDate(next.getDate() + delta * 7);
      return next;
    });
  }

  async function reloadSheets() {
    await loadWeekSheet();
    await loadDaySheet();
    if (mode === 'period') await loadCustomSheet();
  }

  function openSubmitModal(ctx: SubmitTimesheetContext) {
    setSubmitContext(ctx);
  }

  function openHeaderSubmit() {
    openSubmitModal({
      scope: mode === 'day' ? 'day' : 'range',
      periodStart: periodFrom,
      periodEnd: periodTo,
    });
  }

  function openScopedSubmit(scope: TimesheetSubmitScopeRequest) {
    if (scope.entryId) {
      const day = scope.entryDate ?? today;
      openSubmitModal({
        scope: 'entry',
        entryId: scope.entryId,
        periodStart: day,
        periodEnd: day,
        taskId: scope.taskId,
        taskName: scope.taskName,
        projectId: scope.projectId,
        projectName: scope.projectName,
        clientId: scope.clientId,
        clientName: scope.clientName,
      });
      return;
    }
    if (scope.taskId) {
      openSubmitModal({
        scope: 'task',
        periodStart: periodFrom,
        periodEnd: periodTo,
        taskId: scope.taskId,
        taskName: scope.taskName,
        projectId: scope.projectId,
        projectName: scope.projectName,
        clientId: scope.clientId,
        clientName: scope.clientName,
      });
      return;
    }
    if (scope.projectId) {
      openSubmitModal({
        scope: 'project',
        periodStart: periodFrom,
        periodEnd: periodTo,
        projectId: scope.projectId,
        projectName: scope.projectName,
        clientId: scope.clientId,
        clientName: scope.clientName,
      });
      return;
    }
    if (scope.clientId) {
      openSubmitModal({
        scope: 'client',
        periodStart: periodFrom,
        periodEnd: periodTo,
        clientId: scope.clientId,
        clientName: scope.clientName,
      });
    }
  }

  async function handleSubmitConfirm(ctx: SubmitTimesheetContext) {
    setSubmittingPeriod(true);
    try {
      const result = await api<SubmitPreviewResponse & { period?: unknown }>(
        '/timesheets/submit',
        {
          method: 'POST',
          body: buildSubmitBody(ctx),
        },
      );
      const count = result.submittedEntryCount ?? result.entryCount ?? 0;
      const mins = result.submittedMinutes ?? result.minutes ?? 0;
      toast.success(
        count > 0
          ? `Submitted ${count} ${count === 1 ? 'entry' : 'entries'} · ${formatHoursMinutes(mins)}`
          : 'Submitted for approval',
      );
      setSubmitContext(null);
      setSubmittingPeriod(false);
      refresh();
      void reloadSheets().catch((err) => {
        toast.error(getErrorMessage(err, 'Could not refresh timesheet'));
      });
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not submit'));
      setSubmittingPeriod(false);
    }
  }

  async function handleStart(values: {
    description: string;
    taskId: string;
    projectId: string;
    clientId: string;
    ticketId?: string;
  }) {
    if (running) {
      toast.error('Stop the current timer first');
      return;
    }
    if (!values.clientId || !values.projectId) {
      toast.error('Pick a client and project before starting the timer');
      return;
    }
    if (dayLockedByOrg(today)) {
      toast.error(
        `Dates before ${formatDisplayDate(timesheetLockBefore!)} are locked by organisation settings.`,
      );
      return;
    }
    if (dailyHoursCapEnabled && todayTotalMinutes >= 8 * 60) {
      toast.error(
        'Daily 8h limit reached — edit or remove time before starting a timer.',
      );
      return;
    }
    setStarting(true);
    try {
      const description = values.description.trim();
      if (!description) {
        toast.error('Description is required');
        return;
      }
      const body: CreateTimeEntryInput = {
        entryDate: today,
        source: 'timer',
        startTime: wallIsoNowOnDate(today),
        line: {
          durationMinutes: 1,
          description,
          projectId: values.projectId,
          clientId: values.clientId,
          ...(values.taskId ? { taskId: values.taskId } : {}),
          ...(values.ticketId ? { ticketId: values.ticketId } : {}),
        },
      };
      await api<TimeEntry>('/time-entries', { method: 'POST', body });
      toast.success('Timer started');
      refresh();
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not start timer'));
    } finally {
      setStarting(false);
    }
  }

  async function handleStop() {
    if (!running) return;
    if (running.startTime) {
      const elapsed = Math.max(
        1,
        Math.round(
          (Date.now() - new Date(running.startTime).getTime()) / 60_000,
        ),
      );
      const runningMins = (running.timeLines ?? []).reduce(
        (s, line) => s + (line.durationMinutes ?? 0),
        0,
      );
      const withoutRunning = Math.max(0, todayTotalMinutes - runningMins);
      if (
        dailyHoursCapEnabled &&
        withoutRunning + elapsed > 8 * 60
      ) {
        const remaining = Math.max(0, 8 * 60 - withoutRunning);
        toast.error(
          `Stopping would exceed the 8h daily limit (${remaining}m remaining, timer at ${elapsed}m). Edit or remove other time first.`,
        );
        setConfirmAction(null);
        return;
      }
    }
    setStopping(true);
    try {
      await api(`/time-entries/${running.id}/stop`, {
        method: 'PATCH',
        body: {
          endTime: wallIsoNowOnDate(
            running.entryDate?.slice(0, 10) || today,
          ),
        },
      });
      toast.success('Timer stopped');
      setConfirmAction(null);
      setStopping(false);
      refresh();
      void reloadSheets().catch((err) => {
        toast.error(getErrorMessage(err, 'Could not refresh timesheet'));
      });
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not stop timer'));
      setStopping(false);
    }
  }

  function runConfirmedAction() {
    if (!confirmAction) return;
    if (confirmAction.kind === 'stop-timer') void handleStop();
  }

  async function handleAddTimeSubmit(values: AddTimeValues) {
    setSubmitting(true);
    try {
      const durationMinutes = durationMinutesFromAddValues(values);
      const range = isoRangeFromAddValues(values);
      const body: CreateTimeEntryInput = {
        entryDate: values.entryDate,
        source: 'manual',
        startTime: range.startTime,
        endTime: range.endTime,
        line: {
          ...(values.taskId ? { taskId: values.taskId } : {}),
          projectId: values.projectId || undefined,
          clientId: values.clientId || undefined,
          durationMinutes,
          description: values.description.trim(),
          ...(values.ticketId ? { ticketId: values.ticketId } : {}),
        },
      };
      await api<TimeEntry>('/time-entries', { method: 'POST', body });
      toast.success('Time entry added');
      setModal(null);
      setSubmitting(false);
      refresh();
      void reloadSheets().catch((err) => {
        toast.error(getErrorMessage(err, 'Could not refresh timesheet'));
      });
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not add time'));
      setSubmitting(false);
    }
  }

  async function handleEditEntrySubmit(values: AddTimeValues) {
    if (!modal || modal.type !== 'edit-entry') return;
    const entry = modal.entry;
    const line = entry.timeLines?.[0];
    if (!line) return;
    setSubmitting(true);
    try {
      const durationMinutes = durationMinutesFromAddValues(values);
      const range = isoRangeFromAddValues(values);
      await api(`/time-entries/${entry.id}`, {
        method: 'PATCH',
        body: {
          entryDate: values.entryDate,
          startTime: range.startTime,
          endTime: range.endTime,
        } satisfies UpdateTimeEntryInput,
      });
      await api(`/time-lines/${line.id}`, {
        method: 'PATCH',
        body: {
          taskId: values.taskId || null,
          projectId: values.projectId || null,
          clientId: values.clientId || null,
          durationMinutes,
          description: values.description.trim(),
          ticketId: values.ticketId || null,
        } satisfies UpdateTimeLineInput,
      });
      toast.success('Entry updated');
      setModal(null);
      setSubmitting(false);
      refresh();
      void reloadSheets().catch((err) => {
        toast.error(getErrorMessage(err, 'Could not refresh timesheet'));
      });
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not update entry'));
      setSubmitting(false);
    }
  }

  async function handleDeleteConfirm() {
    if (!deleting) return;
    setDeleteLoading(true);
    try {
      await api(`/time-entries/${deleting.id}`, { method: 'DELETE' });
      toast.success('Entry deleted');
      setDeleting(null);
      setDeleteLoading(false);
      refresh();
      void reloadSheets().catch((err) => {
        toast.error(getErrorMessage(err, 'Could not refresh timesheet'));
      });
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not delete'));
      setDeleteLoading(false);
    }
  }

  const activeSheet =
    mode === 'day' ? daySheet : mode === 'week' ? weekSheet : customSheet;
  const periodLocked =
    mode === 'day' ? dayLocked : mode === 'week' ? weekLocked : customLocked;
  const activeSlotDay = mode === 'day' ? today : slotDay;
  const timesheetLockBefore =
    me?.organisation?.timesheetLockBefore?.slice(0, 10) || null;
  const dayLockedByOrg = (day: string) =>
    Boolean(timesheetLockBefore && day < timesheetLockBefore);
  const rangeTouchesOrgLock = Boolean(
    timesheetLockBefore && periodFrom < timesheetLockBefore,
  );
  const rangeFullyOrgLocked = Boolean(
    timesheetLockBefore && periodTo < timesheetLockBefore,
  );
  const canMutateTime = canEdit && !periodLocked;
  const activeDayOrgLocked = dayLockedByOrg(activeSlotDay);
  const canMutateActiveDay = canMutateTime && !activeDayOrgLocked;
  /** Allow submit when any day in range is still unlocked; API skips locked drafts. */
  const canSubmitOrgOk = !rangeFullyOrgLocked;

  const periodDayList = useMemo(() => {
    if (mode === 'day') return [today];
    if (mode === 'week') return weekDays;
    return dateParamsInRange(customRange.from, customRange.to);
  }, [mode, today, weekDays, customRange.from, customRange.to]);

  const periodMonths = useMemo(
    () =>
      mode === 'period'
        ? yearMonthsInRange(customRange.from, customRange.to)
        : [],
    [mode, customRange.from, customRange.to],
  );

  const chipDayList = useMemo(() => {
    if (mode !== 'period') return periodDayList;
    return dateParamsInYearMonth(periodDayList, periodChipMonth);
  }, [mode, periodDayList, periodChipMonth]);

  useEffect(() => {
    if (mode === 'day') {
      setSlotDay(today);
      return;
    }
    setPanelFocus('range');
    if (mode === 'week') {
      setSlotDay(weekDays.includes(today) ? today : weekFrom);
      return;
    }
    const months = yearMonthsInRange(customRange.from, customRange.to);
    const preferred =
      periodDayList.includes(today)
        ? yearMonthFromDateParam(today)
        : (months[0] ?? yearMonthFromDateParam(customRange.from));
    setPeriodChipMonth(preferred);
    const daysInMonth = dateParamsInYearMonth(periodDayList, preferred);
    setSlotDay((prev) =>
      daysInMonth.includes(prev)
        ? prev
        : (daysInMonth[0] ?? periodDayList[0] ?? customRange.from),
    );
  }, [
    mode,
    today,
    weekDays,
    weekFrom,
    customRange.from,
    customRange.to,
    periodDayList,
  ]);

  const panelEntries = useMemo(() => {
    if (mode === 'day' || panelFocus === 'range') return periodEntries;
    return periodEntries.filter(
      (e) => e.entryDate.slice(0, 10) === panelFocus,
    );
  }, [mode, panelFocus, periodEntries]);

  const timersEnabled = me?.organisation?.timersEnabled === true;

  /** Dedupe — period + today overlap when today is in range (was double-counting the 8h cap). */
  const formExistingEntries = useMemo(() => {
    const byId = new Map<string, TimeEntry>();
    for (const entry of periodEntries) byId.set(entry.id, entry);
    for (const entry of todayEntries) byId.set(entry.id, entry);
    return [...byId.values()];
  }, [periodEntries, todayEntries]);

  const todayTotalMinutes = useMemo(
    () =>
      todayEntries.reduce(
        (sum, entry) =>
          sum +
          (entry.timeLines ?? []).reduce(
            (s, line) => s + (line.durationMinutes ?? 0),
            0,
          ),
        0,
      ),
    [todayEntries],
  );
  const weekTotalMinutes = useMemo(
    () =>
      weekEntries.reduce(
        (sum, entry) =>
          sum +
          (entry.timeLines ?? []).reduce(
            (s, line) => s + (line.durationMinutes ?? 0),
            0,
          ),
        0,
      ),
    [weekEntries],
  );
  const dailyHoursCapEnabled =
    me?.organisation?.dailyHoursCapEnabled === true;
  const atDailyCap =
    dailyHoursCapEnabled && todayTotalMinutes >= 8 * 60;
  const dailyRemaining = Math.max(0, 8 * 60 - todayTotalMinutes);
  const nearDailyCap =
    dailyHoursCapEnabled && !atDailyCap && dailyRemaining <= 60;
  const timerBlockingSubmit = Boolean(running);

  function openAddTime(opts?: {
    taskId?: string;
    projectId?: string;
    clientId?: string;
    ticketId?: string;
    entryDate?: string;
    startTime?: string;
    endTime?: string;
  }) {
    const day = opts?.entryDate ?? activeSlotDay;
    if (day > today) {
      toast.error('Cannot log time for a future date');
      return;
    }
    if (dayLockedByOrg(day)) {
      toast.error(
        `Dates before ${formatDisplayDate(timesheetLockBefore!)} are locked by organisation settings.`,
      );
      return;
    }
    if (day === today && atDailyCap) {
      toast.error(
        'Daily 8h limit reached — edit or remove time before adding more.',
      );
      return;
    }
    const suggested =
      opts?.startTime && opts?.endTime
        ? { startTime: opts.startTime, endTime: opts.endTime }
        : suggestNextRange(periodEntries, day);
    setModal({
      type: 'add-time',
      taskId: opts?.taskId,
      projectId: opts?.projectId,
      clientId: opts?.clientId,
      ticketId: opts?.ticketId,
      entryDate: day,
      startTime: suggested.startTime,
      endTime: suggested.endTime,
    });
  }

  function shiftPeriodChipMonth(delta: -1 | 1) {
    const next = adjacentYearMonth(periodMonths, periodChipMonth, delta);
    if (!next) return;
    setPeriodChipMonth(next);
    const daysInMonth = dateParamsInYearMonth(periodDayList, next);
    setSlotDay((prev) =>
      daysInMonth.includes(prev) ? prev : (daysInMonth[0] ?? prev),
    );
    setPanelFocus((prev) => {
      if (prev === 'range') return prev;
      return daysInMonth.includes(prev) ? prev : 'range';
    });
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        title="Timesheet"
        description="Log time on your project tasks, then submit for approval."
        helpKey="timesheet"
      />

      {/* Period toolbar — flat under header */}
      <div className="space-y-3 border-b border-border/50 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-2.5">
            <div
              className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-navy/10 pb-px"
              role="group"
              aria-label="Timesheet period"
            >
              <div className="flex gap-1">
                {(
                  [
                    ['day', 'Day'],
                    ['week', 'Week'],
                    ['period', 'Period'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={
                      mode === id
                        ? 'cursor-pointer border-b-2 border-coral px-3 py-2 text-sm font-medium text-coral'
                        : 'cursor-pointer border-b-2 border-transparent px-3 py-2 text-sm text-slate hover:text-navy'
                    }
                    onClick={() => setMode(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {mode === 'day' ? (
                  <h2 className="text-lg font-semibold tracking-tight text-ink">
                    Today · {formatDisplayDate(today)}
                  </h2>
                ) : mode === 'week' ? (
                  <h2 className="text-lg font-semibold tracking-tight text-ink">
                    Week of {formatWeekLabel(weekBounds.from, weekBounds.to)}
                  </h2>
                ) : (
                  <h2 className="text-lg font-semibold tracking-tight text-ink">
                    {formatDisplayDateRange(customRange.from, customRange.to)}
                  </h2>
                )}
                {periodLocked ? (
                  <span className="text-xs font-medium uppercase tracking-wide text-slate">
                    Locked
                  </span>
                ) : null}
                {timesheetLockBefore &&
                (activeDayOrgLocked || rangeTouchesOrgLock) ? (
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900">
                    View only · before{' '}
                    {formatDisplayDate(timesheetLockBefore)}
                  </span>
                ) : null}
              </div>
              {mode === 'week' ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => shiftWeek(-1)}
                  >
                    Prev
                  </Button>
                  {!isCurrentWeek ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setWeekAnchor(new Date())}
                    >
                      This week
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => shiftWeek(1)}
                    disabled={isCurrentWeek}
                  >
                    Next
                  </Button>
                </div>
              ) : null}
            </div>

            {mode === 'period' ? (
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-xs text-slate">
                  From
                  <Input
                    type="date"
                    value={customFrom}
                    max={today}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    className="w-auto"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs text-slate">
                  To
                  <Input
                    type="date"
                    value={customTo}
                    max={today}
                    onChange={(e) => setCustomTo(e.target.value)}
                    className="w-auto"
                  />
                </label>
              </div>
            ) : null}

            <p className="text-sm text-slate">
              {timerBlockingSubmit
                ? 'Stop the running timer before submitting.'
                : periodLocked
                  ? 'This period is locked — entries are read-only.'
                  : activeDayOrgLocked || rangeTouchesOrgLock
                    ? `Organisation lock — viewing only for dates before ${formatDisplayDate(timesheetLockBefore!)}. You can browse history but cannot add, edit, or submit those days.`
                    : 'Submit draft time when ready. After approval you can still add drafts and submit again.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {canImportTime ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => setImportOpen(true)}
              >
                Import
              </Button>
            ) : null}
            {canMutateActiveDay ? (
              <Button
                type="button"
                variant="secondary"
                disabled={atDailyCap && mode === 'day'}
                onClick={() => openAddTime()}
              >
                Add time
              </Button>
            ) : null}
            {canEdit ? (
              <Button
                type="button"
                loading={submittingPeriod}
                disabled={
                  submittingPeriod ||
                  !activeSheet?.canSubmit ||
                  periodLocked ||
                  !canSubmitOrgOk ||
                  timerBlockingSubmit
                }
                onClick={() => openHeaderSubmit()}
              >
                Submit
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <p className="text-sm text-ink">
            <span className="font-medium tabular-nums">
              {formatHoursMinutes(todayTotalMinutes)}
            </span>
            {dailyHoursCapEnabled ? (
              <span className="text-slate"> of 8h today</span>
            ) : (
              <span className="text-slate"> today</span>
            )}
          </p>
          <p className="text-sm text-ink">
            <span className="font-medium tabular-nums">
              {formatHoursMinutes(weekTotalMinutes)}
            </span>
            <span className="text-slate"> this week</span>
          </p>
          {atDailyCap ? (
            <p className="text-sm text-danger">
              Daily 8h limit reached — stop or edit existing time before adding
              more.
            </p>
          ) : nearDailyCap ? (
            <p className="text-sm text-slate">
              {formatHoursMinutes(dailyRemaining)} left before the 8h daily
              limit.
            </p>
          ) : null}
          {entriesPossiblyIncomplete ? (
            <p className="text-sm text-slate">
              Some entries could not be loaded — totals may be incomplete.
            </p>
          ) : null}
        </div>
      </div>

      {timersEnabled || running ? (
        <TimerBar
          running={running}
          tasks={tasks}
          projects={projects}
          canEdit={
            (canMutateActiveDay &&
              !dayLocked &&
              timersEnabled &&
              !dayLockedByOrg(today)) ||
            Boolean(running)
          }
          starting={starting}
          stopping={stopping}
          atDailyCap={atDailyCap}
          preselectTaskId={timersEnabled ? pendingTrackTaskId : null}
          onPreselectConsumed={() => setPendingTrackTaskId(null)}
          onStart={handleStart}
          onStop={async () => {
            setConfirmAction({ kind: 'stop-timer' });
          }}
        />
      ) : null}

      {loading && periodEntries.length === 0 ? (
        <ListSkeleton rows={4} />
      ) : error ? (
        <div className="rounded-xl border border-border/50 bg-card/60 px-5 py-6">
          <p className="text-sm font-medium text-danger">{error}</p>
          <Button
            type="button"
            variant="secondary"
            className="mt-4"
            onClick={reloadPeriod}
          >
            Try again
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs font-medium uppercase tracking-wide text-slate">
                Day slots · {formatDisplayDate(activeSlotDay)}
              </p>
              {mode === 'period' && periodMonths.length > 1 ? (
                <div
                  className="inline-flex items-stretch overflow-hidden rounded-lg border border-border bg-card shadow-sm"
                  role="group"
                  aria-label="Period month"
                >
                  <button
                    type="button"
                    className="cursor-pointer border-r border-border bg-card px-3 py-2 text-sm font-semibold text-ink transition hover:bg-coral-tint hover:text-coral disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-card disabled:hover:text-ink"
                    disabled={
                      !adjacentYearMonth(periodMonths, periodChipMonth, -1)
                    }
                    onClick={() => shiftPeriodChipMonth(-1)}
                    aria-label="Previous month"
                  >
                    ‹ Prev
                  </button>
                  <span className="flex min-w-[7rem] items-center justify-center bg-coral-tint/40 px-3 py-2 text-sm font-semibold tabular-nums text-coral">
                    {formatDisplayYearMonth(periodChipMonth)}
                  </span>
                  <button
                    type="button"
                    className="cursor-pointer border-l border-border bg-card px-3 py-2 text-sm font-semibold text-ink transition hover:bg-coral-tint hover:text-coral disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-card disabled:hover:text-ink"
                    disabled={
                      !adjacentYearMonth(periodMonths, periodChipMonth, 1)
                    }
                    onClick={() => shiftPeriodChipMonth(1)}
                    aria-label="Next month"
                  >
                    Next ›
                  </button>
                </div>
              ) : null}
            </div>
            {mode !== 'day' ? (
              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => setPanelFocus('range')}
                  className={`cursor-pointer rounded-lg border px-3 py-2 text-left text-sm font-semibold shadow-sm transition ${
                    panelFocus === 'range'
                      ? 'border-coral/40 bg-coral-tint text-coral'
                      : 'border-border bg-card text-ink hover:border-coral/30 hover:bg-coral-tint/50 hover:text-coral'
                  }`}
                >
                  {mode === 'week' ? 'Week' : 'This period'}
                  <span className="font-medium opacity-80"> · All days</span>
                </button>
                <PeriodDayCalendar
                  days={chipDayList}
                  selected={panelFocus}
                  onSelectDay={(day) => {
                    setPanelFocus(day);
                    setSlotDay(day);
                  }}
                />
                <p className="text-xs text-slate">
                  {panelFocus === 'range'
                    ? mode === 'week'
                      ? 'Showing full week'
                      : 'Showing full period'
                    : `Showing ${weekdayShort(panelFocus)} · ${formatDisplayDate(panelFocus)}`}
                  {panelFocus === 'range'
                    ? ` · slots for ${formatDisplayDate(activeSlotDay)}`
                    : null}
                </p>
              </div>
            ) : null}
            <DayHourSlots
              entryDate={activeSlotDay}
              entries={periodEntries}
              projectsById={projectsById}
              tasks={tasks}
              disabled={!canMutateActiveDay}
              onAddRange={(range) =>
                openAddTime({
                  entryDate: range.entryDate,
                  startTime: range.startTime,
                  endTime: range.endTime,
                })
              }
            />
          </div>
          <TimesheetPanel
            mode={mode}
            tasks={tasks}
            projectsById={projectsById}
            entries={panelEntries}
            canEdit={
              panelFocus === 'range'
                ? canMutateTime && !rangeTouchesOrgLock
                : canMutateActiveDay
            }
            canSubmit={
              Boolean(activeSheet?.canSubmit) &&
              !periodLocked &&
              canSubmitOrgOk &&
              !timerBlockingSubmit
            }
            submittingScope={submittingPeriod}
            timerBusy={starting || stopping}
            runningTaskId={runningTaskId}
            defaultEntryDate={activeSlotDay}
            onAddTime={(taskId, entryDate, projectId, clientId) => {
              openAddTime({
                taskId,
                projectId,
                clientId,
                entryDate: entryDate ?? activeSlotDay,
              });
            }}
            onEditEntry={(entry) => {
              const day = entry.entryDate.slice(0, 10);
              if (dayLockedByOrg(day)) {
                toast.error(
                  `Dates before ${formatDisplayDate(timesheetLockBefore!)} are locked by organisation settings.`,
                );
                return;
              }
              setModal({ type: 'edit-entry', entry });
            }}
            onDeleteEntry={(entry) => {
              const day = entry.entryDate.slice(0, 10);
              if (dayLockedByOrg(day)) {
                toast.error(
                  `Dates before ${formatDisplayDate(timesheetLockBefore!)} are locked by organisation settings.`,
                );
                return;
              }
              setDeleting(entry);
            }}
            onStartTimer={
              timersEnabled
                ? (opts) => {
                    const task = opts.taskId
                      ? tasks.find((t) => t.id === opts.taskId)
                      : undefined;
                    const projectId =
                      opts.projectId || task?.projectId || '';
                    const project = projectId
                      ? projectsById.get(projectId)
                      : undefined;
                    void handleStart({
                      description:
                        opts.description?.trim() ||
                        task?.name?.trim() ||
                        'Timer',
                      taskId: opts.taskId ?? '',
                      projectId,
                      clientId:
                        opts.clientId ||
                        project?.clientId ||
                        project?.client?.id ||
                        '',
                    });
                  }
                : undefined
            }
            onSubmitScope={(scope) => openScopedSubmit(scope)}
          />
        </div>
      )}

      <Modal
        open={modal?.type === 'add-time'}
        title={
          modal?.type === 'add-time' &&
          modal.taskId &&
          periodEntries.some((e) =>
            (e.timeLines ?? []).some((l) => l.taskId === modal.taskId),
          )
            ? 'Add more time'
            : 'Add time'
        }
        description="Client and project are required. Task and ticket are optional. Start and end must not overlap another entry."
        onClose={() => !submitting && setModal(null)}
        size="xl"
      >
        {modal?.type === 'add-time' ? (
          <AddTimeForm
            tasks={tasks}
            projects={projects}
            defaultTaskId={modal.taskId}
            defaultProjectId={modal.projectId}
            defaultClientId={modal.clientId}
            defaultTicketId={modal.ticketId}
            defaultDate={
              modal.entryDate ??
              (mode === 'period' ? customRange.from : today)
            }
            defaultRange={
              modal.startTime && modal.endTime
                ? { startTime: modal.startTime, endTime: modal.endTime }
                : null
            }
            existingEntries={formExistingEntries}
            dailyHoursCapEnabled={dailyHoursCapEnabled}
            timesheetLockBefore={timesheetLockBefore}
            submitting={submitting}
            submitLabel="Add entry"
            onSubmit={handleAddTimeSubmit}
            onCancel={() => setModal(null)}
          />
        ) : null}
      </Modal>

      <Modal
        open={modal?.type === 'edit-entry'}
        title="Edit entry"
        description="Update task, time, and note. Locked periods cannot be changed."
        onClose={() => !submitting && setModal(null)}
        size="xl"
      >
        {modal?.type === 'edit-entry' ? (
          <AddTimeForm
            tasks={tasks}
            projects={projects}
            initialEntry={modal.entry}
            existingEntries={formExistingEntries}
            dailyHoursCapEnabled={dailyHoursCapEnabled}
            timesheetLockBefore={timesheetLockBefore}
            submitting={submitting}
            submitLabel="Save entry"
            onSubmit={handleEditEntrySubmit}
            onCancel={() => setModal(null)}
          />
        ) : null}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleting)}
        title="Delete entry?"
        description="This removes the time entry and its hours from the period."
        confirmLabel="Delete"
        danger
        loading={deleteLoading}
        onConfirm={() => void handleDeleteConfirm()}
        onCancel={() => setDeleting(null)}
      />

      <SubmitTimesheetModal
        open={Boolean(submitContext)}
        context={submitContext}
        loading={submittingPeriod}
        onClose={() => !submittingPeriod && setSubmitContext(null)}
        onConfirm={handleSubmitConfirm}
      />

      <ConfirmDialog
        open={confirmAction?.kind === 'stop-timer'}
        title="Stop timer?"
        description="Stopping finalises this timer as a time entry. You can still edit it while it stays in draft."
        confirmLabel="Stop timer"
        loading={stopping}
        onConfirm={() => runConfirmedAction()}
        onCancel={() => setConfirmAction(null)}
      />

      <ImportModal
        open={importOpen && canImportTime}
        kind="time"
        onClose={() => setImportOpen(false)}
        onImported={() => {
          refresh();
          void reloadSheets();
        }}
      />
    </div>
  );
}

export default function TimePage() {
  return (
    <Suspense fallback={<ListSkeleton rows={6} />}>
      <TimePageInner />
    </Suspense>
  );
}
