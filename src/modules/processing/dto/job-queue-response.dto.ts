import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { JobResponseDto } from './job-response.dto';

export class JobQueueItemDto extends JobResponseDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  rootJobId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  parentJobId!: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    description: 'Posição 1-based na fila quando status é queued',
  })
  queuePosition!: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  failureReason!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  suggestedAction!: string | null;
}

export class JobsStatusSummaryDto {
  @ApiProperty({ example: 2 })
  queued!: number;

  @ApiProperty({ example: 1 })
  running!: number;

  @ApiProperty({ example: 10 })
  completed!: number;

  @ApiProperty({ example: 1 })
  failed!: number;
}

export class JobListResponseDto {
  @ApiProperty({ type: [JobQueueItemDto] })
  items!: JobQueueItemDto[];

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 10 })
  limit!: number;

  @ApiProperty({ example: 14 })
  total!: number;

  @ApiProperty({ type: JobsStatusSummaryDto })
  summary!: JobsStatusSummaryDto;
}
