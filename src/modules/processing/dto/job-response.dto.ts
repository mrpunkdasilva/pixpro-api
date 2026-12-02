import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { EffectiveAiConfig } from '../../projects/ai-config/effective-ai-config';
import { JobStage } from '../enums/job-stage.enum';
import { JobStatus } from '../enums/job-status.enum';

export class JobResponseDto {
  @ApiProperty({ example: '68a1f2c4d3e4b5a6f7c8d9e0' })
  id!: string;

  @ApiProperty({ example: '2f4c1a7e-9b30-4d61-8ba2-7c1e5f0a9d34' })
  jobId!: string;

  @ApiProperty({ example: '68a1f2c4d3e4b5a6f7c8d9e1' })
  imageId!: string;

  @ApiProperty({ example: 'detect-objects' })
  effect!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  modelId!: string | null;

  @ApiProperty({ enum: JobStatus })
  status!: JobStatus;

  @ApiProperty({
    enum: JobStage,
    description: 'Etapa atual, preservada quando o job falha.',
  })
  stage!: JobStage;

  @ApiProperty({ type: Object, additionalProperties: true })
  parameters!: Record<string, string | number | boolean>;

  @ApiPropertyOptional({ type: Object, nullable: true })
  effectiveAiConfig!: EffectiveAiConfig | null;

  @ApiProperty({ example: '7b1e4a20-6c8d-4f39-9a52-0d6e8b1c3f47' })
  correlationId!: string;

  @ApiPropertyOptional()
  imageName?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  retryJobId?: string;

  @ApiPropertyOptional({ type: String })
  projectId?: string;

  @ApiPropertyOptional({ example: 'PROVIDER_TIMEOUT' })
  failureCode?: string;

  @ApiPropertyOptional({ example: 'O provedor excedeu o tempo limite.' })
  failureMessage?: string;

  @ApiPropertyOptional()
  retryCount?: number;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  failedAt?: Date;

  @ApiProperty({ example: false })
  duplicate!: boolean;

  @ApiProperty({ example: 0, minimum: 0 })
  progress!: number;

  @ApiProperty({ example: 1, minimum: 1 })
  attempt!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date | string;
}
