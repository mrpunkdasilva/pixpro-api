import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { Batch, BatchDocument } from '../../batches/schemas/batch.schema';
import { BatchStatus } from '../../batches/enums/batch.status.enum';
import { EventPublisher } from '../../events/event-publisher';
import { ImageFailureCode } from '../../images/enums/image-failure-code.enum';
import { ImageAiStatus } from '../../images/enums/image-ai-status.enum';
import { ImageStatus } from '../../images/enums/image.status.enum';
import { Image, ImageDocument } from '../../images/schemas/image.schema';
import { JobStage } from '../enums/job-stage.enum';
import { JobStatus } from '../enums/job-status.enum';
import { ProcessingHandlerRegistry } from '../processing-handler.registry';
import { Job, JobDocument } from '../schemas/job.schema';
import { describeJobFailure, runJobStep } from '../job-failure';

function readJobId(payload: unknown): string {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !('jobId' in payload) ||
    typeof payload.jobId !== 'string'
  ) {
    throw new Error('Invalid processing.requested payload');
  }
  return payload.jobId;
}

@Injectable()
export class JobRequestedHandler {
  constructor(
    @InjectModel(Job.name) private readonly jobModel: Model<JobDocument>,
    @InjectModel(Batch.name) private readonly batchModel: Model<BatchDocument>,
    @InjectModel(Image.name) private readonly imageModel: Model<ImageDocument>,
    private readonly events: EventPublisher,
    registry: ProcessingHandlerRegistry,
  ) {
    registry.register('processing.requested', ({ payload, correlationId }) =>
      this.handle(readJobId(payload), correlationId),
    );
  }

  async handle(jobId: string, correlationId: string): Promise<void> {
    const job = await this.jobModel
      .findOneAndUpdate(
        { jobId, status: JobStatus.QUEUED },
        {
          $set: {
            status: JobStatus.RUNNING,
            stage: JobStage.PREPARATION,
          },
        },
        { new: true },
      )
      .exec();
    if (!job) return;

    const batchId = new Types.ObjectId(String(job._id));
    const retries = { count: 0 };
    const run = <T>(operation: () => Promise<T>) =>
      runJobStep(operation, retries);
    try {
      await run(async () =>
        this.jobModel.updateOne(
          { _id: job._id, status: JobStatus.RUNNING },
          { $set: { batchId } },
        ),
      );

      await run(async () =>
        this.batchModel.updateOne(
          { _id: batchId },
          {
            $setOnInsert: {
              ...(job.projectId ? { projectId: job.projectId } : {}),
              ownerId: job.ownerId,
              sourceImageId: job.imageId,
              effects: job.effects ?? [job.effect],
              modelId: job.modelId,
              backgroundModelId: job.backgroundModelId,
              upscaleModelId: job.upscaleModelId,
              parameters: job.parameters,
              effectiveAiConfig: job.effectiveAiConfig,
              total: 1,
              status: BatchStatus.QUEUED,
            },
          },
          { upsert: true },
        ),
      );

      const image = await run(async () =>
        this.imageModel.updateOne(
          { _id: job.imageId, deleted: false },
          {
            $set: {
              status: ImageStatus.PROCESSING,
              batchId,
              ...(job.modelId ? { aiStatus: ImageAiStatus.PENDING } : {}),
            },
          },
        ),
      );
      if (image.matchedCount === 0) {
        throw Object.assign(new Error('Imagem indisponível.'), {
          code: 'ORIGINAL_UNAVAILABLE',
        });
      }

      const eventId = randomUUID();
      await run(() =>
        this.events.publish('pixpro.images.events', {
          eventId,
          version: 1,
          type: 'BatchQueued',
          occurredAt: new Date().toISOString(),
          correlationId,
          payload: {
            batchId: String(batchId),
            ...(job.projectId ? { projectId: String(job.projectId) } : {}),
            total: 1,
            effects: job.effects ?? [job.effect],
            correlationId,
          },
        }),
      );
      if (retries.count > 0) {
        await this.jobModel.updateOne(
          { _id: job._id, status: JobStatus.RUNNING },
          { $set: { retryCount: retries.count } },
        );
      }
    } catch (error) {
      const failure = describeJobFailure(error);
      await this.jobModel.updateOne(
        { _id: job._id, status: JobStatus.RUNNING },
        {
          $set: {
            status: JobStatus.FAILED,
            stage: JobStage.PREPARATION,
            failureCode: failure.code,
            failureMessage: failure.message,
            retryCount: retries.count,
            failedAt: new Date(),
          },
        },
      );
      await this.batchModel.updateOne(
        { _id: batchId, status: BatchStatus.QUEUED },
        { $set: { status: BatchStatus.FAILED, failed: 1 } },
      );
      await this.imageModel.updateOne(
        {
          _id: job.imageId,
          batchId,
          status: ImageStatus.PROCESSING,
          deleted: false,
        },
        {
          $set: {
            status: ImageStatus.FAILED,
            aiStatus: ImageAiStatus.FAILED,
            failureCode: ImageFailureCode.PROCESSING_FAILED,
            failureReason: failure.message,
            failedAt: new Date(),
          },
        },
      );
    }
  }
}
