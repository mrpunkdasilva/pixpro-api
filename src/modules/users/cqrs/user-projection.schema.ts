import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const USERS_READ_CONNECTION = 'users-read';
export const USERS_KAFKA = Symbol('USERS_KAFKA');

@Schema({ collection: 'user_projections', versionKey: false })
export class UserProjection {
  @Prop({ required: true })
  revision!: number;

  @Prop({ required: true, default: false })
  deleted!: boolean;

  @Prop()
  name?: string;

  @Prop()
  email?: string;

  @Prop()
  status?: string;

  @Prop()
  createdAt?: Date;

  @Prop()
  updatedAt?: Date;
}

export const UserProjectionSchema =
  SchemaFactory.createForClass(UserProjection);
UserProjectionSchema.index({ deleted: 1, createdAt: -1, _id: 1 });
UserProjectionSchema.index({ deleted: 1, status: 1, createdAt: -1, _id: 1 });

export interface UserSnapshot {
  id: string;
  revision: number;
  deleted: boolean;
  name?: string;
  email?: string;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
}
