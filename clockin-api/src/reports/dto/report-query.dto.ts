import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
} from '../../common/pagination';

const GROUP_BY = [
  'project',
  'client',
  'user',
  'task',
  'manager',
  'department',
] as const;

/** Normalize repeated query keys or a comma-separated string into a UUID array. */
export function toUuidArray(value: unknown): string[] | undefined {
  if (value == null || value === '') return undefined;
  const raw = Array.isArray(value) ? value : String(value).split(',');
  const ids = raw
    .map((entry) => String(entry).trim())
    .filter((entry) => entry.length > 0);
  return ids.length > 0 ? ids : undefined;
}

/** Merge singular + plural query ids (deduped). Empty → undefined. */
export function resolveIds(
  singular?: string,
  plural?: string[],
): string[] | undefined {
  const ids = [...(plural ?? []), ...(singular ? [singular] : [])];
  const unique = [...new Set(ids.filter(Boolean))];
  return unique.length > 0 ? unique : undefined;
}

const uuidArrayTransform = Transform(({ value }) => toUuidArray(value));

export class ReportSummaryQueryDto {
  @IsDateString()
  dateFrom!: string;

  @IsDateString()
  dateTo!: string;

  @IsOptional()
  @IsIn(GROUP_BY)
  groupBy?: (typeof GROUP_BY)[number] = 'project';

  @IsOptional()
  @IsUUID()
  clientId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  clientIds?: string[];

  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  projectIds?: string[];

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  userIds?: string[];

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  departmentIds?: string[];

  @IsOptional()
  @IsUUID()
  taskId?: string;
}

export class ReportDetailedQueryDto {
  @IsDateString()
  dateFrom!: string;

  @IsDateString()
  dateTo!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = DEFAULT_PAGE;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize?: number = DEFAULT_PAGE_SIZE;

  @IsOptional()
  @IsUUID()
  clientId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  clientIds?: string[];

  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  projectIds?: string[];

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  userIds?: string[];

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  departmentIds?: string[];

  @IsOptional()
  @IsUUID()
  taskId?: string;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  billable?: boolean;
}

export class ReportBudgetQueryDto {
  @IsDateString()
  dateFrom!: string;

  @IsDateString()
  dateTo!: string;

  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  projectIds?: string[];

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  departmentIds?: string[];

  @IsOptional()
  @IsIn(['approved', 'pending', 'all'])
  entryStatus?: 'approved' | 'pending' | 'all' = 'approved';
}

export class ReportApprovalsQueryDto {
  @IsDateString()
  dateFrom!: string;

  @IsDateString()
  dateTo!: string;

  @IsOptional()
  @IsIn(['submitted', 'approved', 'rejected', 'all'])
  status?: 'submitted' | 'approved' | 'rejected' | 'all' = 'all';

  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  projectIds?: string[];

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  userIds?: string[];

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  departmentIds?: string[];
}

/** Utilisation — spreadsheet formula for a calendar month */
export class ReportUtilisationQueryDto {
  /** YYYY-MM */
  @Matches(/^\d{4}-\d{2}$/)
  yearMonth!: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @IsUUID()
  userId?: string;

  /** Line manager membership id */
  @IsOptional()
  @IsUUID()
  managerId?: string;

  @IsOptional()
  @IsUUID()
  clientId?: string;

  @IsOptional()
  @IsUUID()
  projectId?: string;
}

/** Change Request dashboard — ticket value KPIs + CR-linked approved time */
export class ReportCrQueryDto {
  @IsDateString()
  dateFrom!: string;

  @IsDateString()
  dateTo!: string;

  @IsOptional()
  @IsUUID()
  clientId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  clientIds?: string[];

  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  projectIds?: string[];

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  userIds?: string[];

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @uuidArrayTransform
  @IsUUID('4', { each: true })
  departmentIds?: string[];
}
