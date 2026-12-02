import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  NOTIFICATION_KINDS,
  type NotificationKind,
  type NotificationResultKeys,
} from '../schemas/notification.schema';

export class NotificationItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  _id!: string;

  @ApiProperty()
  eventId!: string;

  @ApiProperty({ enum: NOTIFICATION_KINDS })
  kind!: NotificationKind;

  @ApiProperty()
  titleKey!: string;

  @ApiProperty()
  messageKey!: string;

  @ApiProperty({ type: Object, additionalProperties: true })
  params!: Record<string, unknown>;

  @ApiProperty()
  read!: boolean;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  readAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty()
  jobId!: string;

  @ApiProperty()
  imageId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  correlationId!: string | null;

  @ApiPropertyOptional({ type: Object, nullable: true })
  resultKeys!: NotificationResultKeys | null;

  @ApiProperty({
    description: 'Cursor opaco para recuperar eventos posteriores a este',
  })
  cursor!: string;
}

export class NotificationPageDto {
  @ApiProperty({ type: [NotificationItemDto] })
  items!: NotificationItemDto[];

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty({ description: 'Janela de retenção em dias' })
  retentionDays!: number;

  @ApiProperty({ description: 'Total de não lidas do usuário' })
  unreadCount!: number;
}
