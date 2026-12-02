import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CreateBatchDto {
  @ApiProperty({
    description: 'Efeitos a serem aplicados (ex: grayscale, blur)',
    example: ['grayscale', 'detect-objects'],
    type: [String],
  })
  @Transform(({ value }) => {
    // Trata tanto ["blur"] quanto "blur,grayscale" vindo do form-data
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') return value.split(',').map((v) => v.trim());
    return value;
  })
  @IsArray()
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  effects!: string[];

  @ApiPropertyOptional({
    description:
      'Identificador opaco de um modelo compatível. Quando omitido, a API escolhe o primeiro modelo configurado para cada operação de IA.',
    example: 'mdl_84f2',
  })
  @ValidateIf((_dto, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  modelId?: string;

  @ApiPropertyOptional({
    description:
      'Parâmetros do modelo selecionado. No multipart/form-data, envie um JSON serializado.',
    type: 'object',
    additionalProperties: true,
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
