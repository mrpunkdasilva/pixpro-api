import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import type { EffectiveAiConfig } from '../../projects/ai-config/effective-ai-config';
import { JobStage } from '../enums/job-stage.enum';
import { JobStatus } from '../enums/job-status.enum';

export type JobDocument = Job & Document;

export const ACTIVE_JOB_STATUSES = [JobStatus.QUEUED, JobStatus.RUNNING];
export const MAX_JOB_CHAIN_ATTEMPTS = 3;

@Schema({ timestamps: true })
export class Job {
  @Prop({ required: true })
  jobId!: string;

  @Prop({ type: Types.ObjectId, ref: 'Image', required: true })
  imageId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Project', default: null })
  projectId?: Types.ObjectId | null;

  @Prop({ required: true })
  effect!: string;

  @Prop({ type: [String], default: undefined })
  effects?: string[];

  @Prop({ type: String })
  backgroundModelId?: string;

  @Prop({ type: String })
  upscaleModelId?: string;

  @Prop({ type: String, default: null })
  modelId?: string | null;

  @Prop({ type: Object, default: {} })
  parameters!: Record<string, string | number | boolean>;

  @Prop({ type: Object, default: null })
  effectiveAiConfig?: EffectiveAiConfig | null;

  @Prop({
    type: String,
    enum: Object.values(JobStatus),
    default: JobStatus.QUEUED,
  })
  status!: JobStatus;

  @Prop({
    type: String,
    enum: Object.values(JobStage),
    default: JobStage.PREPARATION,
  })
  stage!: JobStage;

  @Prop({ type: Types.ObjectId, ref: 'Batch', default: null })
  batchId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Job', default: null })
  rootJobId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Job', default: null })
  parentJobId?: Types.ObjectId | null;

  @Prop({ type: String, default: null })
  failureCode?: string | null;

  @Prop({ type: String, default: null })
  failureReason?: string | null;

  @Prop({ required: true })
  correlationId!: string;

  @Prop({ type: Number, default: 0 })
  progress!: number;

  @Prop({ type: Number, default: 1 })
  attempt!: number;

  @Prop({ type: String })
  failureCode?: string;

  @Prop({ type: String })
  failureMessage?: string;

  @Prop({ type: Number, default: 0 })
  retryCount?: number;

  @Prop({ type: Date })
  failedAt?: Date;

  @Prop({ type: Types.ObjectId, ref: 'Job' })
  retryOf?: Types.ObjectId;

  @Prop({ type: String })
  imageName?: string;

  createdAt!: Date;
  updatedAt!: Date;
}

export const JOB_INDEXES = {
  activeByImage: {
    key: { imageId: 1 },
    options: {
      unique: true,
      partialFilterExpression: { status: { $in: [...ACTIVE_JOB_STATUSES] } },
    },
  },
  byOwner: { key: { ownerId: 1, createdAt: -1 } },
  byRetryOf: {
    key: { retryOf: 1 },
    options: { unique: true, sparse: true },
  },
  byJobId: {
    key: { jobId: 1 },
    options: { unique: true },
  },
  byOwnerCreatedAt: {
    key: { ownerId: 1, createdAt: -1 },
    options: {},
  },
  byOwnerStatusCreatedAt: {
    key: { ownerId: 1, status: 1, createdAt: -1 },
    options: {},
  },
  byOwnerImageCreatedAt: {
    key: { ownerId: 1, imageId: 1, createdAt: -1 },
    options: {},
  },
  byStatusCreatedAt: {
    key: { status: 1, createdAt: 1, _id: 1 },
    options: {},
  },
  byRootJobId: {
    key: { rootJobId: 1 },
    options: {},
  },
} as const;

export const JobSchema = SchemaFactory.createForClass(Job);
JobSchema.index(JOB_INDEXES.byOwner.key);
JobSchema.index(JOB_INDEXES.byRetryOf.key, JOB_INDEXES.byRetryOf.options);
JobSchema.index(JOB_INDEXES.byJobId.key, JOB_INDEXES.byJobId.options);
JobSchema.index(
  JOB_INDEXES.activeByImage.key,
  JOB_INDEXES.activeByImage.options,
);
JobSchema.index(
  JOB_INDEXES.byOwnerCreatedAt.key,
  JOB_INDEXES.byOwnerCreatedAt.options,
);
JobSchema.index(
  JOB_INDEXES.byOwnerStatusCreatedAt.key,
  JOB_INDEXES.byOwnerStatusCreatedAt.options,
);
JobSchema.index(
  JOB_INDEXES.byOwnerImageCreatedAt.key,
  JOB_INDEXES.byOwnerImageCreatedAt.options,
);
JobSchema.index(
  JOB_INDEXES.byStatusCreatedAt.key,
  JOB_INDEXES.byStatusCreatedAt.options,
);
JobSchema.index(JOB_INDEXES.byRootJobId.key, JOB_INDEXES.byRootJobId.options);
