import { ApiProperty } from '@nestjs/swagger';
import { AdminMetricsPeriod } from './query-admin-metrics.dto';

export class AdminMetricsPeriodResponseDto {
  @ApiProperty({ type: Number, enum: [7, 30, 90] })
  days!: AdminMetricsPeriod;

  @ApiProperty({ type: String, format: 'date-time' })
  from!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  to!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  previousFrom!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  previousTo!: string;
}

export class AdminMetricsValueDto {
  @ApiProperty({ type: Number, minimum: 0 })
  current!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  previous!: number;
}

export class AdminMetricsResponseDto {
  @ApiProperty({ type: AdminMetricsPeriodResponseDto })
  period!: AdminMetricsPeriodResponseDto;

  @ApiProperty({ type: AdminMetricsValueDto })
  users!: AdminMetricsValueDto;

  @ApiProperty({ type: AdminMetricsValueDto })
  projects!: AdminMetricsValueDto;

  @ApiProperty({ type: AdminMetricsValueDto })
  images!: AdminMetricsValueDto;

  @ApiProperty({ type: AdminMetricsValueDto })
  jobs!: AdminMetricsValueDto;

  @ApiProperty({ type: AdminMetricsValueDto })
  storageBytes!: AdminMetricsValueDto;

  @ApiProperty({ type: AdminMetricsValueDto })
  errorRate!: AdminMetricsValueDto;

  @ApiProperty({ type: AdminMetricsValueDto })
  jobFailureRate!: AdminMetricsValueDto;

  @ApiProperty({ type: Number, minimum: 0 })
  totalUsers!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  activeUsers!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  totalProjects!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  totalImages!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  totalStorageBytes!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  jobsToday!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  failureRate!: number;

  @ApiProperty({ type: Number, minimum: 0 })
  averageProcessingTimeSeconds!: number;
}
