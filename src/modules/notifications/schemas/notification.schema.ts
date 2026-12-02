import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';

export type NotificationKind =
  'processing.started' | 'processing.completed' | 'processing.failed';

export const NOTIFICATION_KINDS: NotificationKind[] = [
  'processing.started',
  'processing.completed',
  'processing.failed',
];

export interface NotificationResultKeys {
  processedKey?: string;
  processedUrl?: string;
  detections?: unknown;
}

export type NotificationDocument = Notification & Document;

/**
 * Notificação persistida para histórico/recuperação. O texto é sempre uma
 * chave i18n: nenhum erro de provider ou URL de storage é armazenado.
 */
@Schema({ timestamps: true })
export class Notification {
  @Prop({
    type: SchemaTypes.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  })
  ownerId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: NOTIFICATION_KINDS,
    required: true,
  })
  kind!: NotificationKind;

  // Mesmo id entregue no envelope de tempo real. É a chave de deduplicação do
  // replay após reconexão.
  @Prop({ required: true })
  eventId!: string;

  @Prop({ required: true })
  titleKey!: string;

  @Prop({ required: true })
  messageKey!: string;

  @Prop({ type: Object, default: {} })
  params!: Record<string, unknown>;

  @Prop({ required: true })
  jobId!: string;

  @Prop({ required: true })
  imageId!: string;

  @Prop({ type: String, default: null })
  correlationId!: string | null;

  @Prop({ type: Object, default: null })
  resultKeys!: NotificationResultKeys | null;

  @Prop({ type: Date, default: null })
  readAt!: Date | null;

  createdAt!: Date;
  updatedAt!: Date;
}

export const NotificationSchema = SchemaFactory.createForClass(Notification);
// Listagem: mais recentes primeiro, com _id como desempate estável.
NotificationSchema.index({ ownerId: 1, createdAt: -1 });
// Filtro por estado de leitura preservando a mesma ordenação.
NotificationSchema.index({ ownerId: 1, readAt: 1, createdAt: -1 });
// Replay/dedupe: cada evento pertence a um único dono.
NotificationSchema.index(
  { ownerId: 1, eventId: 1 },
  {
    unique: true,
    partialFilterExpression: { eventId: { $type: 'string' } },
  },
);
// Entrega idempotente: o mesmo job nunca gera duas notificações do mesmo tipo.
NotificationSchema.index({ ownerId: 1, kind: 1, jobId: 1 }, { unique: true });
