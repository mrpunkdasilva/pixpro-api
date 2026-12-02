import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn } from 'class-validator';

export const ADMIN_METRICS_PERIODS = [7, 30, 90] as const;

export type AdminMetricsPeriod = (typeof ADMIN_METRICS_PERIODS)[number];

export class QueryAdminMetricsDto {
  @ApiPropertyOptional({ enum: ADMIN_METRICS_PERIODS, default: 30 })
  @Type(() => Number)
  @IsIn(ADMIN_METRICS_PERIODS, {
    message: 'period deve ser um destes valores: 7, 30, 90',
  })
  period: AdminMetricsPeriod = 30;
}
