'use client';

import { useCallback, useEffect, useState } from 'react';
import { TimerBarFields } from '@/components/time/TimeLineForm';
import { Button } from '@/components/ui/Button';
import { formatElapsed } from '@/lib/format-elapsed';
import type { Project, Task, TimeEntry } from '@/types/api';

type TimerBarProps = {
  running: TimeEntry | null;
  tasks: Task[];
  projects: Project[];
  canEdit: boolean;
  /** FINAL FIX 3 — members never see billable */
  showBillable?: boolean;
  /** Tasks → Track: select this task on the idle timer */
  preselectTaskId?: string | null;
  onPreselectConsumed?: () => void;
  starting: boolean;
  stopping: boolean;
  /** Hard 8h day — disable Start only (Stop stays available). */
  atDailyCap?: boolean;
  onStart: (values: {
    description: string;
    taskId: string;
    projectId: string;
    clientId: string;
    ticketId?: string;
  }) => Promise<void>;
  onStop: () => Promise<void>;
};

export function TimerBar({
  running,
  tasks,
  projects,
  canEdit,
  showBillable = false,
  preselectTaskId = null,
  onPreselectConsumed,
  starting,
  stopping,
  atDailyCap = false,
  onStart,
  onStop,
}: TimerBarProps) {
  const [description, setDescription] = useState('');
  const [taskId, setTaskId] = useState('');
  const [ticketId, setTicketId] = useState('');
  const [clientId, setClientId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!preselectTaskId || running) return;
    const match = tasks.find((t) => t.id === preselectTaskId);
    if (!match) return;
    setTaskId(match.id);
    setDescription((prev) => prev || match.name);
    onPreselectConsumed?.();
  }, [preselectTaskId, tasks, running, onPreselectConsumed]);

  useEffect(() => {
    if (!running?.startTime) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running?.startTime, running?.id]);

  useEffect(() => {
    if (running) {
      const line = running.timeLines?.[0];
      setDescription(line?.description ?? '');
      setTaskId(line?.taskId ?? '');
      setTicketId(line?.ticketId ?? '');
      setProjectId(line?.projectId ?? '');
      setClientId(line?.clientId ?? '');
    }
  }, [running]);

  const handleSelectionChange = useCallback(
    (sel: { clientId: string; projectId: string }) => {
      setClientId(sel.clientId);
      setProjectId(sel.projectId);
    },
    [],
  );

  const elapsedSeconds = running?.startTime
    ? Math.max(
        0,
        Math.floor((now - new Date(running.startTime).getTime()) / 1000),
      )
    : 0;

  const busy = starting || stopping;

  async function handleStart() {
    if (!description.trim() || !clientId || !projectId) {
      return;
    }
    await onStart({
      description: description.trim(),
      taskId,
      projectId,
      clientId,
      ticketId: ticketId || undefined,
    });
  }

  return (
    <div
      className={
        running
          ? 'border-b border-coral/25 bg-coral-tint/40 px-1 py-4 sm:px-0'
          : 'border-b border-border/50 px-1 py-4 sm:px-0'
      }
    >
      <TimerBarFields
        description={description}
        onDescriptionChange={setDescription}
        taskId={taskId}
        onTaskChange={(next) => {
          setTaskId(next);
        }}
        ticketId={ticketId}
        onTicketChange={setTicketId}
        onSelectionChange={handleSelectionChange}
        initialProjectId={running?.timeLines?.[0]?.projectId ?? ''}
        initialClientId={running?.timeLines?.[0]?.clientId ?? ''}
        tasks={tasks}
        projects={projects}
        disabled={!canEdit || Boolean(running) || busy}
        showBillable={showBillable}
        storedBillable={
          running ? (running.timeLines?.[0]?.billable ?? null) : null
        }
        actions={
          <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end sm:pl-1">
            <p
              className={
                running
                  ? 'min-w-[7rem] text-right font-mono text-xl font-medium tabular-nums text-coral sm:text-2xl'
                  : 'min-w-[7rem] text-right font-mono text-xl font-medium tabular-nums text-ink sm:text-2xl'
              }
            >
              {formatElapsed(elapsedSeconds)}
            </p>

            {canEdit ? (
              running ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void onStop()}
                  loading={stopping}
                  disabled={busy}
                  className="min-w-[5.5rem]"
                >
                  Stop
                </Button>
              ) : (
                <Button
                  type="button"
                  onClick={() => void handleStart()}
                  loading={starting}
                  disabled={
                    busy ||
                    atDailyCap ||
                    !description.trim() ||
                    !clientId ||
                    !projectId
                  }
                  title={
                    atDailyCap
                      ? 'Daily 8h limit reached'
                      : !description.trim()
                        ? 'Description is required'
                        : !clientId || !projectId
                          ? 'Pick a client and project'
                          : undefined
                  }
                  className="min-w-[5.5rem]"
                >
                  Start
                </Button>
              )
            ) : null}
          </div>
        }
      />
    </div>
  );
}
