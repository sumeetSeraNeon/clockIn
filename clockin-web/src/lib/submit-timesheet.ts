export type SubmitScope =
  | 'entry'
  | 'day'
  | 'task'
  | 'project'
  | 'client'
  | 'pendingAll'
  | 'range';

export type SubmitTimesheetContext = {
  scope: SubmitScope;
  periodStart?: string;
  periodEnd?: string;
  entryId?: string;
  entryIds?: string[];
  taskId?: string;
  taskName?: string;
  projectId?: string;
  projectName?: string;
  clientId?: string;
  clientName?: string;
};

export type SubmitPreviewGroup = {
  clientId: string | null;
  clientName: string;
  entryCount: number;
  minutes: number;
  projects: Array<{
    projectId: string | null;
    projectName: string;
    entryCount: number;
    minutes: number;
    tasks: Array<{
      taskId: string | null;
      taskName: string;
      entryCount: number;
      minutes: number;
    }>;
  }>;
};

export type SubmitSkipped = {
  reason: 'org_lock' | 'period_conflict' | 'period_locked';
  count: number;
  dates: string[];
};

export type SubmitPreviewResponse = {
  rangeStart: string;
  rangeEnd: string;
  lockYmd: string | null;
  runningCount: number;
  entryCount: number;
  minutes: number;
  canSubmit: boolean;
  skipped: SubmitSkipped[];
  groups: SubmitPreviewGroup[];
  entryIds: string[];
  submittedEntryCount?: number;
  submittedMinutes?: number;
};

export type SubmitTimesheetBody = {
  periodStart?: string;
  periodEnd?: string;
  taskId?: string;
  projectId?: string;
  clientId?: string;
  entryIds?: string[];
  pendingAll?: boolean;
};

export function buildSubmitBody(
  ctx: SubmitTimesheetContext,
): SubmitTimesheetBody {
  const scopedFilters = (): Pick<
    SubmitTimesheetBody,
    'taskId' | 'projectId' | 'clientId'
  > => ({
    ...(ctx.taskId && (ctx.scope === 'task' || ctx.scope === 'pendingAll')
      ? { taskId: ctx.taskId }
      : {}),
    ...(ctx.projectId &&
    (ctx.scope === 'project' || ctx.scope === 'pendingAll')
      ? { projectId: ctx.projectId }
      : {}),
    ...(ctx.clientId &&
    (ctx.scope === 'client' || ctx.scope === 'pendingAll')
      ? { clientId: ctx.clientId }
      : {}),
  });

  if (ctx.scope === 'pendingAll') {
    return { pendingAll: true, ...scopedFilters() };
  }

  if (ctx.scope === 'entry') {
    const ids = ctx.entryIds?.length
      ? ctx.entryIds
      : ctx.entryId
        ? [ctx.entryId]
        : [];
    const day = ctx.periodStart ?? ctx.periodEnd;
    return {
      entryIds: ids,
      periodStart: ctx.periodStart ?? day,
      periodEnd: ctx.periodEnd ?? day,
    };
  }

  // Project/task/client opened without a timesheet range → all pending for that filter.
  if (
    !ctx.periodStart ||
    !ctx.periodEnd
  ) {
    return {
      pendingAll: true,
      ...(ctx.scope === 'task' && ctx.taskId ? { taskId: ctx.taskId } : {}),
      ...(ctx.scope === 'project' && ctx.projectId
        ? { projectId: ctx.projectId }
        : {}),
      ...(ctx.scope === 'client' && ctx.clientId
        ? { clientId: ctx.clientId }
        : {}),
    };
  }

  const body: SubmitTimesheetBody = {
    periodStart: ctx.periodStart,
    periodEnd: ctx.periodEnd,
  };

  if (ctx.scope === 'task' && ctx.taskId) body.taskId = ctx.taskId;
  if (ctx.scope === 'project' && ctx.projectId) body.projectId = ctx.projectId;
  if (ctx.scope === 'client' && ctx.clientId) body.clientId = ctx.clientId;

  return body;
}

export function submitScopeLabel(ctx: SubmitTimesheetContext): string {
  switch (ctx.scope) {
    case 'entry':
      return 'This entry';
    case 'day':
      return 'This day';
    case 'task':
      return ctx.taskName ? `Task · ${ctx.taskName}` : 'This task';
    case 'project':
      return ctx.projectName ? `Project · ${ctx.projectName}` : 'This project';
    case 'client':
      return ctx.clientName ? `Client · ${ctx.clientName}` : 'This client';
    case 'pendingAll':
      return 'Everything pending';
    case 'range':
    default:
      return 'Current period';
  }
}

export function skippedReasonLabel(reason: SubmitSkipped['reason']): string {
  switch (reason) {
    case 'org_lock':
      return 'Before organisation lock date';
    case 'period_conflict':
      return 'Already submitted or approved';
    case 'period_locked':
      return 'Period locked';
    default:
      return reason;
  }
}
