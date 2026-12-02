import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';
import { ProjectStatus } from '../enums/project.status.enum';
import type { ProjectAiConfig } from '../ai-config/effective-ai-config';

export type ProjectDocument = Project & Document;

@Schema({ timestamps: true })
export class Project {
  @Prop({ required: true, minlength: 1, maxlength: 120, trim: true })
  name!: string;

  @Prop({ maxlength: 500, trim: true, default: null })
  description?: string;

  // Referência estrita ao Schema de User
  @Prop({ type: Types.ObjectId, ref: User.name, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Image', default: null })
  coverImageId?: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: Object.values(ProjectStatus),
    default: ProjectStatus.ACTIVE,
    index: true,
  })
  status!: ProjectStatus;

  @Prop({ default: false, index: true })
  deleted!: boolean;

  @Prop({ type: Date, default: null })
  deletedAt?: Date | null;

  @Prop({ type: Object, default: null })
  aiConfig?: ProjectAiConfig | null;
}

export const ProjectSchema = SchemaFactory.createForClass(Project);

// Índices compostos para consultas rápidas
ProjectSchema.index({ ownerId: 1, deleted: 1 });
ProjectSchema.index({ createdAt: -1 });
ProjectSchema.index({ deleted: 1, createdAt: 1 });
