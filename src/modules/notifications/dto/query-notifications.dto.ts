import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import {
  NOTIFICATION_KINDS,
  type NotificationKind,
} from '../schemas/notification.schema';

const toBoolean = ({ value }: { value: unknown }): unknown => {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return value;
};

export class QueryNotificationsDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @IsOptional()
  page = 1;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 100 })
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit = 10;

  @ApiPropertyOptional({
    enum: NOTIFICATION_KINDS,
    description: 'Tipo da notificação',
  })
  @IsIn(NOTIFICATION_KINDS)
  @IsOptional()
  kind?: NotificationKind;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'true apenas lidas; false apenas não lidas',
  })
  @Transform(toBoolean)
  @IsBoolean()
  @IsOptional()
  read?: boolean;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'Alias de read=false usado pelo cliente Web',
  })
  @Transform(toBoolean)
  @IsBoolean()
  @IsOptional()
  unreadOnly?: boolean;

  @ApiPropertyOptional({
    description: 'Busca pelo título, mensagem ou nome da imagem',
  })
  @IsString()
  @MaxLength(120)
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({
    description:
      'Cursor opaco retornado em items[].cursor; devolve apenas eventos mais novos',
  })
  @IsString()
  @MaxLength(512)
  @IsOptional()
  since?: string;
}
