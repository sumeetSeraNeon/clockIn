import {
  IsBoolean,
  IsDateString,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateIf,
} from 'class-validator';

export class UpdateOrganisationDto {
  /** ISO 4217 — organisation default currency (FIX 3). */
  @IsOptional()
  @IsString()
  @Length(3, 3)
  @Matches(/^[A-Z]{3}$/, {
    message: 'currency must be a 3-letter ISO code (e.g. GBP)',
  })
  currency?: string;

  /** Allow managers (report:view, no rate:view) to see margin on dashboard/reports. */
  @IsOptional()
  @IsBoolean()
  managersCanSeeMargin?: boolean;

  /** Allow Start timer on the timesheet (default off — range add time). */
  @IsOptional()
  @IsBoolean()
  timersEnabled?: boolean;

  /** Enforce 8h daily timesheet limit (default off). */
  @IsOptional()
  @IsBoolean()
  dailyHoursCapEnabled?: boolean;

  /**
   * Org timesheet cutoff (YYYY-MM-DD). Dates strictly before this are locked.
   * Send null to clear.
   */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsDateString()
  timesheetLockBefore?: string | null;
}
