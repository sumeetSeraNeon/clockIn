import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsOptional,
  IsUUID,
  ValidateIf,
} from 'class-validator';

export class SubmitTimesheetDto {
  /**
   * Inclusive range start (YYYY-MM-DD). Required unless pendingAll.
   * Ignored when pendingAll is true.
   */
  @ValidateIf((o: SubmitTimesheetDto) => !o.pendingAll)
  @IsDateString()
  periodStart?: string;

  /**
   * Inclusive range end (YYYY-MM-DD). Required unless pendingAll.
   * Ignored when pendingAll is true.
   */
  @ValidateIf((o: SubmitTimesheetDto) => !o.pendingAll)
  @IsDateString()
  periodEnd?: string;

  /** Submit only draft/rejected lines for this task. */
  @IsOptional()
  @IsUUID()
  taskId?: string;

  /** Submit only draft/rejected lines for this project (includes no-task lines). */
  @IsOptional()
  @IsUUID()
  projectId?: string;

  /** Submit only draft/rejected lines whose project belongs to this client. */
  @IsOptional()
  @IsUUID()
  clientId?: string;

  /** Submit only these time entries (must belong to the caller). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  entryIds?: string[];

  /**
   * Submit all eligible draft/rejected entries from the org lock date
   * (or unbounded if none) through today. Ignores periodStart/periodEnd.
   */
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  pendingAll?: boolean;
}
