import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IMPORT_MAX_ROWS } from '../import.types';

export class TimeImportRowDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  rowKey!: string;

  @IsString()
  @MaxLength(200)
  name!: string;

  @IsString()
  @MaxLength(320)
  email!: string;

  @IsString()
  @MaxLength(200)
  clientName!: string;

  @IsString()
  @MaxLength(200)
  projectName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  taskName?: string;

  @IsString()
  @MaxLength(10000)
  description!: string;

  @IsString()
  @MaxLength(32)
  startDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  endDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  startTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  endTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  durationH?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  durationDecimal?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  approvalStatus?: string;

  @IsOptional()
  @IsBoolean()
  excluded?: boolean;
}

export class TimeImportPreviewDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(IMPORT_MAX_ROWS)
  @ValidateNested({ each: true })
  @Type(() => TimeImportRowDto)
  rows!: TimeImportRowDto[];
}

export class TimeImportCommitDto extends TimeImportPreviewDto {}
