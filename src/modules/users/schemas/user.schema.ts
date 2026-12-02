import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { Role } from '../enums/role.enum';

export type UserDocument = User & Document;

export const USER_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type UserStatusValue = (typeof USER_STATUSES)[number];

export const PREFERENCE_LANGUAGES = ['pt-BR', 'en'] as const;
export type PreferenceLanguage = (typeof PREFERENCE_LANGUAGES)[number];
export const PREFERENCE_THEMES = ['system', 'light', 'dark'] as const;
export type PreferenceTheme = (typeof PREFERENCE_THEMES)[number];

export const BIO_MAX_LENGTH = 240;
export const COMPANY_MAX_LENGTH = 120;
export const TIMEZONE_MAX_LENGTH = 64;
export const PASSWORD_MAX_LENGTH = 1024;

@Schema({ _id: false })
export class UserPreferences {
  @Prop({ type: String, enum: [...PREFERENCE_LANGUAGES], default: 'pt-BR' })
  language!: PreferenceLanguage;

  @Prop({ type: String, enum: [...PREFERENCE_THEMES], default: 'system' })
  theme!: PreferenceTheme;

  @Prop({ type: Boolean, default: true })
  emailNotifications!: boolean;

  @Prop({ type: Boolean, default: true })
  processingNotifications!: boolean;

  @Prop({ type: Boolean, default: false })
  productUpdates!: boolean;
}

export const UserPreferencesSchema =
  SchemaFactory.createForClass(UserPreferences);

@Schema({ timestamps: true })
export class User {
  @Prop({ default: 1 })
  revision!: number;

  @Prop({ default: true })
  projectionPending!: boolean;

  @Prop()
  projectionCorrelationId?: string;

  @Prop({ default: false })
  deleted!: boolean;

  createdAt!: Date;
  updatedAt!: Date;

  @Prop({ required: true, maxlength: 150 })
  name!: string;

  @Prop({
    required: true,
    unique: true,
    maxlength: 255,
    lowercase: true,
    trim: true,
    index: true,
  })
  email!: string;

  @Prop({ default: 0 })
  tokenVersion!: number;

  @Prop({ required: true, select: false, maxlength: PASSWORD_MAX_LENGTH })
  passwordHash!: string;

  @Prop({
    type: [String],
    enum: Object.values(Role),
    default: [Role.USER],
  })
  roles!: Role[];

  // Refresh token (US-015): só o SHA-256 é guardado, nunca o token em claro.
  // Indexado porque o refresh busca o usuário pelo hash.
  @Prop({ select: false, index: true, sparse: true })
  refreshTokenHash?: string;

  @Prop()
  refreshTokenExpiresAt?: Date;

  // US-018: hashes (SHA-256) dos refresh tokens JÁ rotacionados da cadeia
  // atual. Se algum deles voltar a ser usado, é reuso: a cadeia inteira é
  // revogada. Limitado aos últimos MAX_ROTATED_REFRESH_HASHES (ver
  // UsersService) e zerado a cada login, logout e redefinição de senha.
  @Prop({ type: [String], select: false, default: undefined, index: true })
  rotatedRefreshTokenHashes?: string[];

  @Prop({
    required: true,
    default: 'ACTIVE',
    enum: USER_STATUSES,
    index: true,
  })
  status!: string;

  @Prop({ default: '', maxlength: BIO_MAX_LENGTH })
  bio!: string;

  @Prop({ default: '', maxlength: COMPANY_MAX_LENGTH })
  company!: string;

  @Prop({ default: 'America/Sao_Paulo', maxlength: TIMEZONE_MAX_LENGTH })
  timezone!: string;

  @Prop({ type: UserPreferencesSchema, default: () => ({}) })
  preferences!: UserPreferences;

  @Prop({ select: false })
  passwordResetTokenHash?: string;

  @Prop()
  passwordResetExpiresAt?: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index({ createdAt: -1 });
UserSchema.index({ deleted: 1, createdAt: 1 });
UserSchema.index({ deleted: 1, status: 1, roles: 1, createdAt: -1 });

UserSchema.index({ projectionPending: 1, _id: 1 });
