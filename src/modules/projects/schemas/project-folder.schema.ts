import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { User } from '../../users/schemas/user.schema';
import { Project } from './project.schema';

export type ProjectFolderDocument = ProjectFolder & Document;

@Schema({ timestamps: true })
export class ProjectFolder {
  @Prop({
    type: Types.ObjectId,
    ref: Project.name,
    required: true,
    index: true,
  })
  projectId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: User.name, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, minlength: 1, maxlength: 60, trim: true })
  name!: string;

  @Prop({ required: true, select: false })
  nameKey!: string;

  createdAt!: Date;
  updatedAt!: Date;
}

export const ProjectFolderSchema = SchemaFactory.createForClass(ProjectFolder);

ProjectFolderSchema.index(
  { projectId: 1, nameKey: 1 },
  { unique: true, name: 'unique_folder_name_per_project' },
);
ProjectFolderSchema.index({ projectId: 1, name: 1 });
