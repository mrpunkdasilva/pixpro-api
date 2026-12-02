import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type AuditLogDocument = AuditLog & Document;

@Schema({ timestamps: { createdAt: true, updatedAt: false } })
export class AuditLog {
  @Prop({ required: true, index: true })
  actorId!: string;

  @Prop({ required: true })
  actorEmail!: string;

  @Prop({ required: true, index: true })
  action!: string;

  @Prop({ required: true, index: true })
  targetId!: string;

  @Prop()
  targetEmail?: string;

  @Prop({ default: 'resource' })
  targetType!: string;

  @Prop()
  targetDisplay?: string;

  @Prop({ type: Object, default: {} })
  metadata!: Record<string, unknown>;

  @Prop()
  correlationId?: string;

  @Prop({ default: () => new Date() })
  occurredAt!: Date;

  @Prop()
  expiresAt?: Date;

  readonly createdAt!: Date;
}

export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);
AuditLogSchema.index({ actorId: 1, createdAt: -1 });
AuditLogSchema.index({ action: 1, createdAt: -1 });
AuditLogSchema.index({ targetId: 1, createdAt: -1 });
AuditLogSchema.index({ createdAt: -1 });
