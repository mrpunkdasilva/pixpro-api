import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { IsNotBefore } from '../../shared/validation/is-not-before.validator';

export class QueryAuditDto {
  @ApiPropertyOptional({ description: 'ID ou e-mail do operador' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  actor?: string;

  @ApiPropertyOptional({ description: 'Ação exata ou prefixo' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  action?: string;

  @ApiPropertyOptional({ description: 'ID, e-mail ou descrição do alvo' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  target?: string;

  @ApiPropertyOptional({ description: 'Início do período (ISO 8601)' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: 'Fim do período (ISO 8601)' })
  @IsOptional()
  @IsISO8601()
  @IsNotBefore('from')
  to?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 10;
}
