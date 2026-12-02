import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { IsNotBefore } from '../../shared/validation/is-not-before.validator';
import { ImageAiStatus } from '../enums/image-ai-status.enum';
import { ImageStatus } from '../enums/image.status.enum';

export const IMAGE_SORT_FIELDS = ['name', 'createdAt', 'size'] as const;
export type ImageSortField = (typeof IMAGE_SORT_FIELDS)[number];

export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrderValue = (typeof SORT_ORDERS)[number];

export const IMAGE_EFFECT_FILTERS = [
  'enhance',
  'remove-background',
  'upscale',
  'detect-objects',
  'object-detection',
] as const;
export type ImageEffectFilter = (typeof IMAGE_EFFECT_FILTERS)[number];

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

export class QueryImageDto {
  @ApiPropertyOptional({ default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page?: number = 1;

  @ApiPropertyOptional({ default: 10, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number = 10;

  @ApiPropertyOptional({
    enum: ImageStatus,
    description: 'Status do processamento',
  })
  @IsEnum(ImageStatus)
  @IsOptional()
  status?: ImageStatus;

  @ApiPropertyOptional({
    enum: ImageAiStatus,
    description: 'Estado da etapa de IA (detecção de objetos)',
  })
  @IsEnum(ImageAiStatus)
  @IsOptional()
  aiStatus?: ImageAiStatus;

  @ApiPropertyOptional({
    enum: IMAGE_EFFECT_FILTERS,
    description: 'Efeito aplicado',
  })
  @IsIn(IMAGE_EFFECT_FILTERS)
  @IsOptional()
  effect?: ImageEffectFilter;

  @ApiPropertyOptional({
    description:
      'Início do intervalo de upload (ISO 8601, inclusivo). Ex.: 2026-11-01',
  })
  @IsISO8601({ strict: true })
  @IsOptional()
  uploadedFrom?: string;

  @ApiPropertyOptional({
    description:
      'Fim do intervalo de upload (ISO 8601, inclusivo). Uma data sem hora inclui o dia inteiro.',
  })
  @IsISO8601({ strict: true })
  @IsNotBefore('uploadedFrom', undefined, { endOfDay: true })
  @IsOptional()
  uploadedTo?: string;

  @ApiPropertyOptional({
    enum: IMAGE_SORT_FIELDS,
    description:
      'Campo de ordenação. Sem ele: createdAt desc, ou a ordem manual do projeto quando projectId é informado.',
  })
  @IsIn(IMAGE_SORT_FIELDS, {
    message: `sortBy deve ser um destes valores: ${IMAGE_SORT_FIELDS.join(', ')}`,
  })
  @IsOptional()
  sortBy?: ImageSortField;

  @ApiPropertyOptional({ enum: SORT_ORDERS, default: 'desc' })
  @IsIn(SORT_ORDERS, {
    message: `order deve ser um destes valores: ${SORT_ORDERS.join(', ')}`,
  })
  @IsOptional()
  order?: SortOrderValue;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({ description: 'ObjectId do projeto' })
  @Matches(OBJECT_ID_PATTERN, {
    message: 'projectId deve ser um ObjectId válido',
  })
  @IsOptional()
  projectId?: string;
}
