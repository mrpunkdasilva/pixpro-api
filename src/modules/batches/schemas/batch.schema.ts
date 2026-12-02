import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { BatchStatus } from '../enums/batch.status.enum';
import type { EffectiveAiConfig } from '../../projects/ai-config/effective-ai-config';

export type BatchDocument = Batch & Document;

@Schema({ timestamps: true })
export class Batch {
  @Prop({ type: Types.ObjectId, ref: 'Project', default: null, index: true })
  projectId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: [String], required: true })
  effects!: string[];

  @Prop({ immutable: true })
  modelId?: string;

  /** Modelo de remoção quando o lote também solicita detecção. */
  @Prop({ immutable: true })
  backgroundModelId?: string;

  @Prop({ immutable: true })
  upscaleModelId?: string;

  @Prop({
    type: Object,
    immutable: true,
    default: undefined,
  })
  parameters?: Record<string, string | number | boolean>;

  @Prop({ type: Object, immutable: true, default: null })
  effectiveAiConfig?: EffectiveAiConfig | null;

  @Prop({ type: Types.ObjectId, ref: 'Image', immutable: true })
  sourceImageId?: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(BatchStatus),
    default: BatchStatus.QUEUED,
  })
  status!: BatchStatus;

  @Prop({ default: 0 })
  total!: number;

  @Prop({ default: 0 })
  processed!: number;

  @Prop({ default: 0 })
  failed!: number;
}
export const BatchSchema = SchemaFactory.createForClass(Batch);
BatchSchema.index({ createdAt: 1 });
BatchSchema.index({ status: 1, createdAt: 1 });
