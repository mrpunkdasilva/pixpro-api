import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsObject, IsOptional, IsString } from 'class-validator';

export class ProcessingParametersDto {
  @ApiPropertyOptional({ example: 'enhance' })
  @IsOptional()
  @IsString()
  effect?: string;

  @ApiPropertyOptional({ example: 'mdl_84f2' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  modelId?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { confidence: 0.8 },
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
