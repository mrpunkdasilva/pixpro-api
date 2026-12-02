import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, SchemaTypes, Types } from 'mongoose';
import { ImageAiStatus } from '../enums/image-ai-status.enum';
import { ImageFailureCode } from '../enums/image-failure-code.enum';
import { ImageStatus } from '../enums/image.status.enum';
import { isImageRetryable } from '../image-retry.policy';

export type ImageDocument = Image & Document;

export function normalizeImageName(value: string): string {
  return value
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

class Detection {
  @Prop() label!: string;
  @Prop() confidence!: number;
  @Prop() x?: number;
  @Prop() y?: number;
  @Prop() width?: number;
  @Prop() height?: number;
}

@Schema({ timestamps: true })
export class Image {
  // Nulo quando o projeto foi removido, mas a imagem permanece na galeria.
  @Prop({ type: Types.ObjectId, ref: 'Project', default: null, index: true })
  projectId?: Types.ObjectId | null;

  // Também é desassociado na remoção do projeto para não deixar vínculo órfão.
  @Prop({
    type: SchemaTypes.ObjectId,
    ref: 'Batch',
    default: null,
    index: true,
  })
  batchId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'ProjectFolder', default: null })
  folderId?: Types.ObjectId | null;

  @Prop({ type: Number, default: 0, min: 0 })
  position!: number;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true })
  originalName!: string;

  @Prop({ default: '' })
  searchName?: string;

  @Prop({ required: true })
  mimeType!: string;

  @Prop({ required: true })
  sizeBytes!: number;

  @Prop() width?: number;
  @Prop() height?: number;

  @Prop({ required: true })
  storageKey!: string;

  @Prop() effect?: string;

  @Prop({ required: true })
  url!: string;

  @Prop() processedKey?: string;
  @Prop() processedUrl?: string;
  @Prop() previewKey?: string;
  @Prop() previewUrl?: string;
  @Prop() resultKey?: string;
  @Prop() resultUrl?: string;

  @Prop({ type: Object })
  aiStages?: Record<string, ImageStatus>;

  @Prop({ type: [Detection], default: undefined })
  detections?: Detection[];

  @Prop({
    type: String,
    enum: Object.values(ImageStatus),
    default: ImageStatus.UPLOADED,
  })
  status!: ImageStatus;

  // Documentos anteriores a este campo não o têm; a listagem os trata como
  // NOT_REQUESTED.
  @Prop({
    type: String,
    enum: Object.values(ImageAiStatus),
    default: ImageAiStatus.NOT_REQUESTED,
  })
  aiStatus!: ImageAiStatus;

  @Prop() failureReason?: string;

  @Prop({ type: String, enum: Object.values(ImageFailureCode) })
  failureCode?: ImageFailureCode;

  // Preenchido quando o storage confirma o objeto (webhook) ou o job o encontra.
  @Prop({ type: Date, default: null })
  storageConfirmedAt?: Date | null;

  @Prop({ type: Date })
  failedAt?: Date;

  @Prop({ type: Date })
  expiredAt?: Date;

  // Marca a exclusão pedida pelo usuário: o webhook de remoção que ela gera
  // não deve virar EXPIRED.
  @Prop({ type: Date, default: null })
  deletionRequestedAt?: Date | null;

  // Objetos de uma imagem expirada já removidos do storage pelo job.
  @Prop({ type: Date, default: null })
  storagePurgedAt?: Date | null;

  @Prop({ default: false, index: true })
  deleted!: boolean;

  createdAt!: Date;
  updatedAt!: Date;
}
export const ImageSchema = SchemaFactory.createForClass(Image);
ImageSchema.pre(
  'save',
  function (this: ImageDocument, next: (error?: Error) => void) {
    if (this.isModified('originalName') || !this.searchName) {
      this.searchName = normalizeImageName(this.originalName);
    }
    next();
  },
);
// Galeria: filtros e ordenações (US-049), seguindo igualdade → ordenação →
// intervalo. O _id final é o desempate da ordenação; sem ele o MongoDB
// ordenaria em memória em vez de seguir o índice. O intervalo de upload usa
// createdAt, presente nos índices de data.
export const GALLERY_INDEXES = {
  byCreatedAt: { ownerId: 1, deleted: 1, createdAt: -1, _id: -1 },
  byName: { ownerId: 1, deleted: 1, searchName: 1, _id: 1 },
  bySize: { ownerId: 1, deleted: 1, sizeBytes: 1, _id: 1 },
  byStatusCreatedAt: {
    ownerId: 1,
    deleted: 1,
    status: 1,
    createdAt: -1,
    _id: -1,
  },
  byStatusName: { ownerId: 1, deleted: 1, status: 1, searchName: 1, _id: 1 },
  byStatusSize: { ownerId: 1, deleted: 1, status: 1, sizeBytes: 1, _id: 1 },
  byAiStatusCreatedAt: {
    ownerId: 1,
    deleted: 1,
    aiStatus: 1,
    createdAt: -1,
    _id: -1,
  },
  byAiStatusName: {
    ownerId: 1,
    deleted: 1,
    aiStatus: 1,
    searchName: 1,
    _id: 1,
  },
  byAiStatusSize: { ownerId: 1, deleted: 1, aiStatus: 1, sizeBytes: 1, _id: 1 },
  byEffectCreatedAt: {
    ownerId: 1,
    deleted: 1,
    effect: 1,
    createdAt: -1,
    _id: -1,
  },
  byEffectName: { ownerId: 1, deleted: 1, effect: 1, searchName: 1, _id: 1 },
  byEffectSize: { ownerId: 1, deleted: 1, effect: 1, sizeBytes: 1, _id: 1 },
  byProjectCreatedAt: {
    ownerId: 1,
    deleted: 1,
    projectId: 1,
    createdAt: -1,
    _id: -1,
  },
  byProjectName: {
    ownerId: 1,
    deleted: 1,
    projectId: 1,
    searchName: 1,
    _id: 1,
  },
  byProjectSize: { ownerId: 1, deleted: 1, projectId: 1, sizeBytes: 1, _id: 1 },
} as const;
for (const fields of Object.values(GALLERY_INDEXES)) {
  ImageSchema.index(fields);
}
ImageSchema.index({ deleted: 1, createdAt: 1 });
ImageSchema.index({ status: 1, deleted: 1, createdAt: 1 });
ImageSchema.index({ projectId: 1, folderId: 1, deleted: 1 });
ImageSchema.index({ projectId: 1, position: 1, deleted: 1 });
// Webhooks localizam a imagem pela chave do original ou do derivado.
ImageSchema.index({ storageKey: 1 });
ImageSchema.index({ processedKey: 1 }, { sparse: true });
// Varreduras do job de expiração.
ImageSchema.index({ status: 1, storageConfirmedAt: 1, createdAt: 1 });
ImageSchema.index({ status: 1, failedAt: 1 });

// `retryable` diz ao front-end se faz sentido oferecer "tentar novamente".
ImageSchema.set('toJSON', {
  transform: (_doc, ret) => {
    const json = ret as unknown as Record<string, unknown>;
    if (json.status) json.retryable = isImageRetryable(ret);
    return json;
  },
});
