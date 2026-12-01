import * as XLSX from 'xlsx';

export const IMPORT_MAX_ROWS = 2000;

export type ImportKind =
  | 'clients'
  | 'projects'
  | 'tasks'
  | 'tickets'
  | 'leave'
  | 'time';

export const IMPORT_HEADERS: Record<ImportKind, string[]> = {
  clients: ['client name'],
  projects: ['client name', 'project name'],
  tasks: ['client name', 'project name', 'task name'],
  tickets: ['ticket id', 'subject', 'status', 'type'],
  leave: ['name', 'email', 'leave days'],
  time: [
    'name',
    'email',
    'client name',
    'project name',
    'description',
    'start date',
  ],
};

export const IMPORT_TEMPLATE_FILENAME: Record<ImportKind, string> = {
  clients: 'clients-import-template.csv',
  projects: 'projects-import-template.csv',
  tasks: 'tasks-import-template.csv',
  tickets: 'tickets-import-template.csv',
  leave: 'leave-import-template.csv',
  time: 'timesheet-import-template.csv',
};

export type ParsedImportRow = {
  rowKey: string;
  clientName?: string;
  projectName?: string;
  taskName?: string;
  /** Leave / time import */
  memberName?: string;
  memberEmail?: string;
  leaveDays?: string;
  /** Time import */
  description?: string;
  startDate?: string;
  endDate?: string;
  startTime?: string;
  endTime?: string;
  durationH?: string;
  durationDecimal?: string;
  /** Clockify Approval status → draft | approved */
  approvalStatus?: string;
  /** Freshdesk ticket fields */
  reference?: string;
  title?: string;
  ticketStatus?: string;
  priority?: string;
  ticketType?: string;
  agentName?: string;
  groupName?: string;
  openedAt?: string;
  dueAt?: string;
  resolvedAt?: string;
  closedAt?: string;
  initialResponseAt?: string;
  firstResponseDuration?: string;
  resolutionDuration?: string;
  tags?: string;
  internalAgentName?: string;
  ticketPriority?: string;
  workstream?: string;
  contactName?: string;
  contactEmail?: string;
  contactExternalId?: string;
  source?: string;
  crApprovalStatus?: string;
  crValue?: string;
  crValueCurrency?: string;
};

function normHeader(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function cell(row: Record<string, unknown>, header: string): string {
  const target = normHeader(header);
  for (const [key, value] of Object.entries(row)) {
    if (normHeader(key) === target) {
      if (value === null || value === undefined) return '';
      // Keep large ids as text (avoid scientific notation from Excel numbers).
      if (typeof value === 'number' && Number.isFinite(value)) {
        if (
          target === 'contact internal id' ||
          target === 'ticket id' ||
          !Number.isInteger(value)
        ) {
          return value.toLocaleString('en-GB', {
            useGrouping: false,
            maximumFractionDigits: 0,
          });
        }
        return String(value);
      }
      return String(value).trim();
    }
  }
  return '';
}

/** First non-empty cell among header aliases (Clockify + template). */
function cellAlias(
  row: Record<string, unknown>,
  ...headers: string[]
): string {
  for (const header of headers) {
    const value = cell(row, header);
    if (value) return value;
  }
  return '';
}

/** True if the sheet has at least one of the given header names. */
function hasAnyHeader(present: Set<string>, ...headers: string[]): boolean {
  return headers.some((h) => present.has(normHeader(h)));
}

function assertTimeImportHeaders(present: Set<string>): void {
  const hasName = hasAnyHeader(present, 'name', 'user');
  const hasEmail = hasAnyHeader(present, 'email');
  const hasClient = hasAnyHeader(present, 'client name', 'client');
  const hasProject = hasAnyHeader(present, 'project name', 'project');
  const hasDescription = hasAnyHeader(present, 'description');
  const hasStartDate = hasAnyHeader(present, 'start date');

  const missing: string[] = [];
  if (!hasName) missing.push('name (or User)');
  if (!hasEmail) missing.push('email');
  if (!hasClient) missing.push('client name (or Client)');
  if (!hasProject) missing.push('project name (or Project)');
  if (!hasDescription) missing.push('description');
  if (!hasStartDate) missing.push('start date');

  if (missing.length) {
    throw new Error(
      `Missing column(s): ${missing.join(', ')}. Clockify exports and the timesheet template are both accepted.`,
    );
  }
}

/** Download a CSV template with the exact headers for this import. */
export function downloadImportTemplate(kind: ImportKind): void {
  const headers =
    kind === 'tickets'
      ? [
          'Client',
          'Project',
          'Ticket ID',
          'Subject',
          'Status',
          'Priority',
          'Source',
          'Type',
          'Agent',
          'Group',
          'Created time',
          'Due by Time',
          'Resolved time',
          'Closed time',
          'Initial response time',
          'First response time (in hrs)',
          'Resolution time (in hrs)',
          'Tags',
          'Internal agent',
          'Ticket Priority',
          'Workstream',
          'Full name',
          'Contact ID',
          'Contact Internal ID',
          'CR Approval',
          'CR Value',
          'CR Currency',
        ]
      : kind === 'time'
        ? [
            'User',
            'Email',
            'Client',
            'Project',
            'Task',
            'Description',
            'Start Date',
            'End Date',
            'Start Time',
            'End Time',
            'Duration (h)',
            'Duration (decimal)',
            'Approval Status',
          ]
        : IMPORT_HEADERS[kind];
  const csv = `${headers.join(',')}\n`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = IMPORT_TEMPLATE_FILENAME[kind];
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Parse CSV or Excel (.xlsx) into normalised row objects.
 * Throws a user-facing Error on bad headers / empty / oversize files.
 */
export async function parseImportFile(
  kind: ImportKind,
  file: File,
): Promise<ParsedImportRow[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error('The file has no sheets');
  }
  const sheet = workbook.Sheets[sheetName];
  const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: false,
  });

  if (!raw.length) {
    throw new Error('The file has no data rows');
  }
  if (raw.length > IMPORT_MAX_ROWS) {
    throw new Error(`Import is limited to ${IMPORT_MAX_ROWS} rows`);
  }

  const first = raw[0];
  const present = new Set(Object.keys(first).map(normHeader));
  if (kind === 'time') {
    assertTimeImportHeaders(present);
  } else {
    const required = IMPORT_HEADERS[kind];
    const missing = required.filter((h) => !present.has(normHeader(h)));
    if (missing.length) {
      throw new Error(
        `Missing column(s): ${missing.join(', ')}. Expected: ${required.join(', ')}`,
      );
    }
  }

  return raw.map((row, index) => {
    const base: ParsedImportRow = { rowKey: `r-${index}` };
    if (kind === 'clients') {
      return { ...base, clientName: cell(row, 'client name') };
    }
    if (kind === 'projects') {
      return {
        ...base,
        clientName: cell(row, 'client name'),
        projectName: cell(row, 'project name'),
      };
    }
    if (kind === 'tasks') {
      return {
        ...base,
        clientName: cell(row, 'client name'),
        projectName: cell(row, 'project name'),
        taskName: cell(row, 'task name'),
      };
    }
    if (kind === 'leave') {
      return {
        ...base,
        memberName: cell(row, 'name'),
        memberEmail: cell(row, 'email'),
        leaveDays: cell(row, 'leave days'),
      };
    }
    if (kind === 'time') {
      return {
        ...base,
        memberName: cellAlias(row, 'name', 'user'),
        memberEmail: cellAlias(row, 'email'),
        clientName: cellAlias(row, 'client name', 'client'),
        projectName: cellAlias(row, 'project name', 'project'),
        taskName: cellAlias(row, 'task name', 'task'),
        description: cellAlias(row, 'description'),
        startDate: cellAlias(row, 'start date'),
        endDate: cellAlias(row, 'end date'),
        startTime: cellAlias(row, 'start time'),
        endTime: cellAlias(row, 'end time'),
        durationH: cellAlias(row, 'duration h', 'duration (h)'),
        durationDecimal: cellAlias(
          row,
          'duration decimal',
          'duration (decimal)',
        ),
        approvalStatus: cellAlias(row, 'approval status'),
      };
    }

    const clientFromCol = cell(row, 'client');
    const tags = cell(row, 'tags');
    return {
      ...base,
      clientName: clientFromCol || tags,
      projectName: cell(row, 'project'),
      reference: cell(row, 'ticket id'),
      title: cell(row, 'subject'),
      ticketStatus: cell(row, 'status'),
      priority: cell(row, 'priority'),
      ticketType: cell(row, 'type'),
      agentName: cell(row, 'agent'),
      groupName: cell(row, 'group'),
      openedAt: cell(row, 'created time'),
      dueAt: cell(row, 'due by time'),
      resolvedAt: cell(row, 'resolved time'),
      closedAt: cell(row, 'closed time'),
      initialResponseAt: cell(row, 'initial response time'),
      firstResponseDuration: cell(row, 'first response time (in hrs)'),
      resolutionDuration: cell(row, 'resolution time (in hrs)'),
      tags,
      internalAgentName: cell(row, 'internal agent'),
      ticketPriority: cell(row, 'ticket priority'),
      workstream: cell(row, 'workstream'),
      contactName: cell(row, 'full name'),
      contactEmail: cell(row, 'contact id'),
      contactExternalId: cell(row, 'contact internal id'),
      source: cell(row, 'source'),
      crApprovalStatus: cell(row, 'cr approval'),
      crValue: cell(row, 'cr value'),
      crValueCurrency: cell(row, 'cr currency'),
    };
  });
}
