import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import type { EffectiveAiConfig } from '../effective-ai-config';

export class EffectiveAiConfigDto implements EffectiveAiConfig {
  @ApiProperty({ nullable: true, example: 'mdl_84f2' })
  modelId!: string | null;

  @ApiProperty({ nullable: true, example: 'Rápido' })
  name!: string | null;

  @ApiProperty({ nullable: true, example: 'PixPro' })
  provider!: string | null;

  @ApiProperty({
    enum: ['detect-objects', 'remove-background', 'upscale'],
    nullable: true,
  })
  operation!: EffectiveAiConfig['operation'];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { confidence: 0.5 },
  })
  parameters!: Record<string, string | number | boolean>;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: {
      modelId: 'project',
      parameters: { confidence: 'request' },
    },
  })
  sources!: EffectiveAiConfig['sources'];

  @ApiProperty({ example: '2026-11-26T12:00:00.000Z' })
  resolvedAt!: string;
}

export class UpdateProjectAiConfigDto {
  @ApiPropertyOptional({
    nullable: true,
    description:
      'ID do modelo no catálogo. Omitido mantém o atual; null remove o override.',
    example: 'mdl_84f2',
  })
  @ValidateIf((_dto, value) => value !== undefined && value !== null)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  modelId?: string | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'Mapa de parâmetros. Omitido mantém os atuais; {} remove todos os overrides.',
    example: { confidence: 0.7 },
  })
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  })
  @IsOptional()
  @IsObject()
  parameters?: Record<string, unknown>;
}

export class ProjectAiConfigResponseDto {
  @ApiProperty({ example: '507f1f77bcf86cd799439011' })
  projectId!: string;

  @ApiProperty({ nullable: true, example: 'mdl_84f2' })
  modelId!: string | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { confidence: 0.7 },
  })
  overrides!: Record<string, unknown>;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { confidence: 0.5 },
  })
  defaults!: Record<string, unknown>;

  @ApiProperty({ type: EffectiveAiConfigDto, nullable: true })
  effective!: EffectiveAiConfig | null;
}

export class ValidateProjectAiConfigResponseDto {
  @ApiProperty({ example: true })
  valid!: true;

  @ApiProperty({ type: EffectiveAiConfigDto })
  effective!: EffectiveAiConfig;
}
