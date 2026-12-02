import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

// O storage pode reenviar a mesma notificação; guardamos o recibo por 7 dias,
// bem acima da janela de retentativas do Cloudinary.
export const STORAGE_WEBHOOK_RECEIPT_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Recibo de webhook já processado; o _id é o SHA-256 do corpo bruto. */
@Schema({ collection: 'storage_webhook_receipts', versionKey: false })
export class StorageWebhookReceipt {
  @Prop({ type: String, required: true })
  _id!: string;

  @Prop({ type: String, required: true })
  notificationType!: string;

  @Prop({
    type: Date,
    default: () => new Date(),
    expires: STORAGE_WEBHOOK_RECEIPT_TTL_SECONDS,
  })
  receivedAt!: Date;
}

export type StorageWebhookReceiptDocument =
  HydratedDocument<StorageWebhookReceipt>;
export const StorageWebhookReceiptSchema = SchemaFactory.createForClass(
  StorageWebhookReceipt,
);
