import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ResultArtifactDto {
  @ApiProperty()
  key!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  url!: string | null;

  @ApiProperty()
  downloadUrl!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  mimeType!: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  width!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  height!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  sizeBytes!: number | null;
}

export class ResultKeysDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  processedKey!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  processedUrl!: string | null;

  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    nullable: true,
  })
  detections!: unknown[];
}

export class CompletedResultDto {
  @ApiProperty({ example: 'completed' })
  status!: string;

  @ApiProperty()
  imageId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  jobId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  effect!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  modelId!: string | null;

  @ApiProperty({ type: Object, additionalProperties: true })
  parameters!: Record<string, string | number | boolean>;

  @ApiPropertyOptional({ type: Object, nullable: true })
  effectiveAiConfig!: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  attempt!: number | null;

  @ApiProperty({ example: 100 })
  progress!: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  stage!: string | null;

  @ApiProperty({ type: 'array', items: { type: 'object' } })
  stageTimings!: unknown[];

  @ApiProperty({ type: ResultArtifactDto })
  original!: ResultArtifactDto;

  @ApiProperty({ type: ResultArtifactDto })
  result!: ResultArtifactDto;

  @ApiProperty({ type: ResultKeysDto })
  resultKeys!: ResultKeysDto;

  @ApiPropertyOptional({ type: String, nullable: true })
  processedKey!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  processedUrl!: string | null;

  @ApiProperty({ type: 'array', items: { type: 'object' } })
  detections!: unknown[];

  @ApiPropertyOptional({ type: Number, nullable: true })
  width!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  height!: number | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  startedAt!: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  completedAt!: string | null;
}

export class ProcessingResultDto {
  @ApiProperty({ example: 'running' })
  status!: string;

  @ApiProperty()
  imageId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  jobId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  jobStatus!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  stage!: string | null;

  @ApiProperty({ example: 0 })
  progress!: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  effect!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  modelId!: string | null;

  @ApiProperty({ type: Object, additionalProperties: true })
  parameters!: Record<string, string | number | boolean>;

  @ApiPropertyOptional({ type: Object, nullable: true })
  effectiveAiConfig!: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  attempt!: number | null;

  @ApiProperty({ type: 'array', items: { type: 'object' } })
  stageTimings!: unknown[];

  @ApiProperty({ type: ResultArtifactDto })
  original!: ResultArtifactDto;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  startedAt!: string | null;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  completedAt!: string | null;
}
