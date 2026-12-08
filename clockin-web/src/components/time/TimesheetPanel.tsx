'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { CollapserHeader } from '@/components/common/CollapserHeader';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import {
  entryDescription,
  entryDurationMinutes,
  entryStatusLabel,
  entryStatusVariant,
  entryTicketInfo,
  formatEntryTimeLabel,
  isEntryLocked,
  isEntryRunning,
} from '@/lib/entry-display';
import { formatDisplayDate } from '@/lib/date-range';
import { formatHoursMinutes } from '@/lib/format-duration';
import type { Project, Task, TimeEntry } from '@/types/api';

export type TimesheetMode = 'day' | 'week' | 'period';

export type TimesheetSubmitScopeRequest = {
  taskId?: string;
  taskName?: string;
  projectId?: string;
  projectName?: string;
  clientId?: string;
  clientName?: string;
  entryId?: string;
  entryDate?: string;
};

type TimesheetPanelProps = {
  mode: TimesheetMode;
  tasks: Task[];
  projectsById: Map<string, Project>;
  entries: TimeEntry[];
  canEdit: boolean;
  canSubmit?: boolean;
  submittingScope?: boolean;
  timerBusy?: boolean;
  runningTaskId?: string | null;
  onAddTime: (
    taskId?: string,
    entryDate?: string,
    projectId?: string,
    clientId?: string,
  ) => void;
  onEditEntry: (entry: TimeEntry) => void;
  onDeleteEntry: (entry: TimeEntry) => void;
  /** Omit or undefined when org timers are disabled */
  onStartTimer?: (opts: {
    taskId?: string;
    projectId?: string;
    clientId?: string;
    description?: string;
  }) => void;
  /** Scoped submit — task, project, client, or single entry */
  onSubmitScope?: (scope: TimesheetSubmitScopeRequest) => void;
  defaultEntryDate: string;
};

type TaskNode = {
  taskId: string | null;
  taskName: string;
  entries: TimeEntry[];
  totalMinutes: number;
  draftCount: number;
};

type ProjectNode = {
  projectId: string;
  projectName: string;
  totalMinutes: number;
  approvedCount: number;
  totalCount: number;
  tasks: TaskNode[];
};

type ClientNode = {
  clientId: string;
  clientName: string;
  totalMinutes: number;
  projects: ProjectNode[];
};

type SheetTree = {
  clients: ClientNode[];
  unassigned: TaskNode | null;
};

/**
 * Day/Week sheet — Client → Project → Task.
 * Projects with no tasks/time still appear so the project is visible.
 */
export function TimesheetPanel({
  mode,
  tasks,
  projectsById,
  entries,
  canEdit,
  canSubmit = false,
  submittingScope = false,
  timerBusy = false,
  runningTaskId = null,
  onAddTime,
  onEditEntry,
  onDeleteEntry,
  onStartTimer,
  onSubmitScope,
  defaultEntryDate,
}: TimesheetPanelProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const tree = useMemo((): SheetTree => {
    type AccTask = TaskNode & {
      projectId: string | null;
      clientId: string;
      clientName: string;
      projectName: string;
    };

    const byTask = new Map<string, AccTask>();
    let unassigned: TaskNode | null = null;

    for (const entry of entries) {
      const lines = entry.timeLines ?? [];
      const first = lines.find((l) => l.isFirstLine) ?? lines[0];
      const taskId = first?.taskId ?? null;
      const mins = entryDurationMinutes(entry);
      const isDraft =
        entry.status === 'draft' || entry.status === 'rejected';

      const lineProjectId = first?.projectId ?? null;
      const lineClientId = first?.clientId ?? null;

      // True orphan: no task, project, or client — top-level Unassigned.
      if (!taskId && !lineProjectId && !lineClientId) {
        if (!unassigned) {
          unassigned = {
            taskId: null,
            taskName: 'Unassigned',
            entries: [],
            totalMinutes: 0,
            draftCount: 0,
          };
        }
        unassigned.entries.push(entry);
        unassigned.totalMinutes += mins;
        if (isDraft) unassigned.draftCount += 1;
        continue;
      }

      const groupKey = taskId
        ? taskId
        : `no-task:${lineProjectId ?? 'none'}:${lineClientId ?? 'none'}`;
      let g = byTask.get(groupKey);
      if (!g) {
        const task = taskId ? tasks.find((t) => t.id === taskId) : undefined;
        const projectId =
          task?.projectId ?? lineProjectId ?? null;
        const project =
          (projectId ? projectsById.get(projectId) : null) ?? null;
        const projectName =
          task?.project?.name || project?.name || (projectId ? 'Project' : 'No project');
        let clientId =
          project?.client?.id ??
          project?.clientId ??
          lineClientId ??
          'unknown-client';
        let clientName = project?.client?.name?.trim() || '';
        if (!clientName && lineClientId) {
          const sibling = [...projectsById.values()].find(
            (p) =>
              p.clientId === lineClientId || p.client?.id === lineClientId,
          );
          clientId = sibling?.client?.id ?? sibling?.clientId ?? clientId;
          clientName = sibling?.client?.name?.trim() || 'Client';
        }
        if (!clientName) clientName = 'Client';
        g = {
          taskId,
          taskName: task?.name ?? (taskId ? 'Task' : 'No task'),
          entries: [],
          totalMinutes: 0,
          draftCount: 0,
          projectId,
          clientId,
          clientName,
          projectName,
        };
        byTask.set(groupKey, g);
      }
      g.entries.push(entry);
      g.totalMinutes += mins;
      if (isDraft) g.draftCount += 1;
    }

    const clientMap = new Map<string, ClientNode>();

    function ensureProject(
      projectId: string,
      projectName: string,
      clientId: string,
      clientName: string,
    ): ProjectNode {
      let client = clientMap.get(clientId);
      if (!client) {
        client = {
          clientId,
          clientName,
          totalMinutes: 0,
          projects: [],
        };
        clientMap.set(clientId, client);
      }
      let project = client.projects.find((p) => p.projectId === projectId);
      if (!project) {
        project = {
          projectId,
          projectName,
          totalMinutes: 0,
          approvedCount: 0,
          totalCount: 0,
          tasks: [],
        };
        client.projects.push(project);
      }
      return project;
    }

    for (const g of byTask.values()) {
      const pid = g.projectId ?? 'unknown-project';
      const project = ensureProject(
        pid,
        g.projectName,
        g.clientId,
        g.clientName,
      );
      project.tasks.push({
        taskId: g.taskId,
        taskName: g.taskName,
        entries: g.entries,
        totalMinutes: g.totalMinutes,
        draftCount: g.draftCount,
      });
      project.totalMinutes += g.totalMinutes;
      project.totalCount += g.entries.length;
      project.approvedCount += g.entries.filter(
        (e) => e.status === 'approved',
      ).length;
      const client = clientMap.get(g.clientId)!;
      client.totalMinutes += g.totalMinutes;
    }

    // Seed active projects that have no time (and maybe no tasks) this period.
    for (const project of projectsById.values()) {
      if (project.status && project.status !== 'active') continue;
      const clientId = project.client?.id ?? project.clientId ?? 'unknown-client';
      const clientName = project.client?.name?.trim() || 'Client';
      ensureProject(project.id, project.name, clientId, clientName);
    }

    const clients = [...clientMap.values()]
      .map((c) => ({
        ...c,
        projects: c.projects
          .map((p) => ({
            ...p,
            tasks: [...p.tasks].sort((a, b) => {
              if (b.totalMinutes !== a.totalMinutes) {
                return b.totalMinutes - a.totalMinutes;
              }
              return a.taskName.localeCompare(b.taskName);
            }),
          }))
          .sort((a, b) => a.projectName.localeCompare(b.projectName)),
      }))
      .sort((a, b) => a.clientName.localeCompare(b.clientName));

    return { clients, unassigned };
  }, [tasks, projectsById, entries]);

  function toggle(key: string) {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function isOpen(key: string, defaultOpen = false) {
    return expanded[key] ?? defaultOpen;
  }

  if (
    tasks.length === 0 &&
    entries.length === 0 &&
    projectsById.size === 0
  ) {
    return (
      <div className="rounded-xl border border-border/50 bg-card/60 px-5 py-8 text-center">
        <p className="text-sm font-medium text-ink">No project tasks yet</p>
        <p className="mt-1 text-sm text-slate">
          Ask your manager to add you to a project before logging time.
        </p>
      </div>
    );
  }

  const periodLabel =
    mode === 'day' ? 'today' : mode === 'week' ? 'this week' : 'this period';
  const noTimeLogged = entries.length === 0;
  const periodTotalLabel = mode === 'day' ? "Today's total" : 'Period total';
  const hasProjectTree = tree.clients.length > 0;

  function renderTaskSection(
    group: TaskNode,
    ctx?: { projectId?: string; clientId?: string },
  ): ReactNode {
    const key = `task-${group.taskId ?? 'unassigned'}-${ctx?.projectId ?? 'none'}`;
    const open = isOpen(key, false);
    const hasEntries = group.entries.length > 0;
    const sortedEntries = [...group.entries].sort((a, b) => {
      const aT = a.startTime ? new Date(a.startTime).getTime() : 0;
      const bT = b.startTime ? new Date(b.startTime).getTime() : 0;
      return aT - bT;
    });

    return (
      <section key={key} className="border-t border-border/25">
        <CollapserHeader
          level="task"
          open={open}
          title={group.taskName}
          hoursLabel={formatHoursMinutes(group.totalMinutes)}
          hoursSubLabel={periodTotalLabel}
          onToggle={() => toggle(key)}
        />

        {open ? (
          <div className="space-y-4 px-4 pb-4 pt-1 sm:px-5 sm:pl-10 sm:pb-5">
            <ul className="rounded-lg bg-paper/50 px-3 sm:px-4">
              {sortedEntries.map((entry) => {
                const locked = isEntryLocked(entry);
                const running = isEntryRunning(entry);
                const note = entryDescription(entry);
                const ticketInfo = entryTicketInfo(entry);
                const dateLabel = formatDisplayDate(entry.entryDate);

                return (
                  <li
                    key={entry.id}
                    className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 border-b border-border/30 py-3.5 last:border-b-0 ${
                      locked ? 'opacity-60' : ''
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="tabular-nums text-sm font-medium text-ink">
                          {formatEntryTimeLabel(entry)}
                        </span>
                        {ticketInfo ? (
                          <a
                            href={`/tickets/${encodeURIComponent(ticketInfo.reference)}`}
                            className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-coral/10 px-2 py-0.5 text-xs font-semibold text-coral ring-1 ring-coral/25 hover:bg-coral/15"
                            title={
                              ticketInfo.typeLabel
                                ? `${ticketInfo.typeLabel} · ${ticketInfo.reference}`
                                : ticketInfo.reference
                            }
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span className="truncate">
                              {ticketInfo.reference}
                            </span>
                            {ticketInfo.typeLabel ? (
                              <span className="font-medium text-coral/80">
                                · {ticketInfo.typeLabel}
                              </span>
                            ) : null}
                          </a>
                        ) : null}
                        {mode === 'week' || mode === 'period' ? (
                          <span className="text-xs text-slate">
                            {dateLabel}
                          </span>
                        ) : null}
                        {running ? (
                          <Badge variant="coral">Running</Badge>
                        ) : locked || entry.status !== 'draft' ? (
                          <Badge variant={entryStatusVariant(entry.status)}>
                            {entryStatusLabel(entry.status)}
                          </Badge>
                        ) : null}
                      </div>
                      {note ? (
                        <p className="whitespace-normal break-words text-sm text-slate">
                          {note}
                        </p>
                      ) : null}
                    </div>
                    {canEdit && !locked ? (
                      <div className="flex shrink-0 items-start gap-1">
                        {onSubmitScope &&
                        (entry.status === 'draft' ||
                          entry.status === 'rejected') ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={!canSubmit || submittingScope}
                            onClick={() =>
                              onSubmitScope({
                                entryId: entry.id,
                                entryDate: entry.entryDate.slice(0, 10),
                                taskId: group.taskId ?? undefined,
                                taskName: group.taskName,
                                projectId: ctx?.projectId,
                                clientId: ctx?.clientId,
                              })
                            }
                          >
                            Submit
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => onEditEntry(entry)}
                        >
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-danger hover:text-danger"
                          onClick={() => onDeleteEntry(entry)}
                        >
                          Delete
                        </Button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            {canEdit ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    onAddTime(
                      group.taskId ?? undefined,
                      defaultEntryDate,
                      ctx?.projectId,
                      ctx?.clientId,
                    )
                  }
                >
                  {hasEntries ? 'Add more time' : 'Add time'}
                </Button>
                {onStartTimer && (group.taskId || ctx?.projectId) ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={timerBusy || Boolean(runningTaskId)}
                    onClick={() =>
                      onStartTimer({
                        taskId: group.taskId ?? undefined,
                        projectId: ctx?.projectId,
                        clientId: ctx?.clientId,
                        description: group.taskName,
                      })
                    }
                  >
                    {group.taskId && runningTaskId === group.taskId
                      ? 'Running'
                      : 'Start timer'}
                  </Button>
                ) : null}
                {onSubmitScope && group.draftCount > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={!canSubmit || submittingScope}
                    loading={submittingScope}
                    onClick={() =>
                      onSubmitScope({
                        taskId: group.taskId ?? undefined,
                        taskName: group.taskName,
                        projectId: ctx?.projectId,
                        clientId: ctx?.clientId,
                      })
                    }
                  >
                    {group.taskId ? 'Submit task' : 'Submit'}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <div className="space-y-3">
      {noTimeLogged ? (
        <div className="rounded-xl border border-dashed border-border/60 bg-paper/40 px-5 py-6 text-center">
          <p className="text-sm font-medium text-ink">
            No time logged {periodLabel}
          </p>
          <p className="mt-1 text-sm text-slate">
            Start a timer above or add time — pick Client, then Project, then
            Task.
          </p>
          {canEdit ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => onAddTime(undefined, defaultEntryDate)}
            >
              Add time
            </Button>
          ) : null}
        </div>
      ) : null}

      {hasProjectTree || tree.unassigned ? (
        <div className="overflow-hidden rounded-xl border border-border/50 bg-card/70 shadow-sm shadow-navy/[0.03]">
          {tree.clients.map((client) => {
            const clientKey = `client-${client.clientId}`;
            const clientOpen = isOpen(clientKey, false);
            return (
              <div
                key={client.clientId}
                className="border-b border-border/40 last:border-b-0"
              >
                <CollapserHeader
                  level="client"
                  open={clientOpen}
                  title={client.clientName}
                  hoursLabel={formatHoursMinutes(client.totalMinutes)}
                  onToggle={() => toggle(clientKey)}
                  actions={
                    canEdit &&
                    onSubmitScope &&
                    client.projects.some((p) =>
                      p.tasks.some((t) => t.draftCount > 0),
                    ) ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={!canSubmit || submittingScope}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSubmitScope({
                            clientId: client.clientId,
                            clientName: client.clientName,
                          });
                        }}
                      >
                        Submit
                      </Button>
                    ) : null
                  }
                />

                {clientOpen
                  ? client.projects.map((project) => {
                      const projectKey = `project-${project.projectId}`;
                      const projectOpen = isOpen(projectKey, false);
                      const projectDrafts = project.tasks.reduce(
                        (sum, t) => sum + t.draftCount,
                        0,
                      );
                      return (
                        <div
                          key={project.projectId}
                          className="border-t border-border/25"
                        >
                          <CollapserHeader
                            level="project"
                            open={projectOpen}
                            title={project.projectName}
                            hoursLabel={formatHoursMinutes(
                              project.totalMinutes,
                            )}
                            metaLabel={`${project.approvedCount}/${project.totalCount}`}
                            metaTitle="Approved / total entries"
                            onToggle={() => toggle(projectKey)}
                            actions={
                              canEdit &&
                              onSubmitScope &&
                              projectDrafts > 0 ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={!canSubmit || submittingScope}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSubmitScope({
                                      projectId: project.projectId,
                                      projectName: project.projectName,
                                      clientId: client.clientId,
                                      clientName: client.clientName,
                                    });
                                  }}
                                >
                                  Submit
                                </Button>
                              ) : null
                            }
                          />

                          {projectOpen ? (
                            <div>
                              {project.tasks.length > 0 ? (
                                project.tasks.map((task) =>
                                  renderTaskSection(task, {
                                    projectId: project.projectId,
                                    clientId: client.clientId,
                                  }),
                                )
                              ) : (
                                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 pl-10 text-sm text-slate">
                                  <p>No tasks / no time on this project yet.</p>
                                  {canEdit ? (
                                    <div className="flex flex-wrap gap-2">
                                      <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        onClick={() =>
                                          onAddTime(
                                            undefined,
                                            defaultEntryDate,
                                            project.projectId,
                                            client.clientId,
                                          )
                                        }
                                      >
                                        Add time
                                      </Button>
                                    </div>
                                  ) : null}
                                </div>
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    })
                  : null}
              </div>
            );
          })}

          {tree.unassigned ? (
            <div className="border-t border-border/40">
              {renderTaskSection(tree.unassigned)}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
