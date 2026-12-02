import { Injectable, Logger, Inject, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'crypto';

import { Batch, BatchDocument } from '../../batches/schemas/batch.schema';
import { Image, ImageDocument } from '../../images/schemas/image.schema';
import { BatchStatus } from '../../batches/enums/batch.status.enum';
import { ImageStatus } from '../../images/enums/image.status.enum';
import { ImageFailureCode } from '../../images/enums/image-failure-code.enum';
import { ImageAiStatus } from '../../images/enums/image-ai-status.enum';
import { JobStatus } from '../enums/job-status.enum';
import { Job, JobDocument } from '../schemas/job.schema';

// Efeito que aciona o provider de IA em ImageProcessorService.
const AI_DETECTION_EFFECT = 'detect-objects';

import { ImageProcessorService } from '../services/image-processor.service';
import { StorageProvider } from '../../storage/storage-provider.interface';
import { EventPublisher } from '../../events/event-publisher';
import { ProcessingHandlerRegistry } from '../processing-handler.registry';
import { STORAGE_PROVIDER } from '../../storage/storage.tokens';
import { MetricsService } from '../../metrics/metrics.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { Job, JobDocument } from '../schemas/job.schema';
import { JobStage } from '../enums/job-stage.enum';
import { JobStatus } from '../enums/job-status.enum';
import { describeJobFailure, runJobStep } from '../job-failure';

@Injectable()
export class BatchQueuedHandler {
  private readonly logger = new Logger(BatchQueuedHandler.name);

  constructor(
    @InjectModel(Batch.name) private readonly batchModel: Model<BatchDocument>,
    @InjectModel(Image.name) private readonly imageModel: Model<ImageDocument>,
    private readonly imageProcessor: ImageProcessorService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    private readonly eventPublisher: EventPublisher,
        private readonly metricsService: MetricsService,
    private readonly notifications: NotificationsService,
    registry: ProcessingHandlerRegistry,
    @Optional()
    @InjectModel(Job.name)
    private readonly jobModel?: Model<JobDocument>,
  ) {
    // O registro no construtor conecta este handler ao despacho por tipo de evento.
    registry.register('BatchQueued', ({ payload, correlationId }) => {
      if (
        typeof payload !== 'object' ||
        payload === null ||
        !('batchId' in payload) ||
        typeof payload.batchId !== 'string' ||
        !('effects' in payload) ||
        !Array.isArray(payload.effects) ||
        !payload.effects.every((effect: unknown) => typeof effect === 'string')
      ) {
        throw new Error('Invalid BatchQueued payload');
      }
      return this.handle(
        { batchId: payload.batchId, effects: payload.effects },
        correlationId,
      );
    });
  }

  private async finishJob(
    job: JobDocument,
    stage: JobStage,
    retryCount: number,
    failure?: ReturnType<typeof describeJobFailure>,
  ): Promise<void> {
    await this.jobModel.updateOne(
      { _id: job._id, status: JobStatus.RUNNING },
      {
        $set: failure
          ? {
              status: JobStatus.FAILED,
              stage,
              retryCount,
              failureCode: failure.code,
              failureMessage: failure.message,
              failedAt: new Date(),
            }
          : {
              status: JobStatus.COMPLETED,
              stage: JobStage.COMPLETED,
              progress: 100,
              retryCount,
            },
      },
    );
  }

  // Processa imagens pendentes do lote e publica o resultado agregado ao final.
  async handle(
    payload: { batchId: string; effects: string[] },
    correlationId: string,
  ): Promise<void> {
    const { batchId, effects } = payload;
    const batch = await this.batchModel.findById(batchId);

    if (!batch) return;
    const incorrectlyCompleted =
      batch.status === BatchStatus.COMPLETED &&
      batch.total > 0 &&
      batch.processed === 0 &&
      batch.failed === 0;
    if (batch.status !== BatchStatus.QUEUED && !incorrectlyCompleted) return;

    const sourceJob = batch.sourceImageId
      ? await this.jobModel
          .findOne({ batchId: batch._id, status: JobStatus.RUNNING })
          .exec()
      : null;
    let images: ImageDocument[];
    try {
      images = await this.imageModel.find({
        ...(batch.sourceImageId
          ? {
              _id: batch.sourceImageId,
              ownerId: batch.ownerId,
              status: ImageStatus.PROCESSING,
              ...(sourceJob && { batchId: batch._id }),
            }
          : { batchId: batch._id, status: ImageStatus.UPLOADED }),
        deleted: false,
      });
      if (images.length > 0) {
        batch.status = BatchStatus.PROCESSING;
        await batch.save();
      }
    } catch (error) {
      if (!sourceJob) throw error;
      await this.finishJob(
        sourceJob,
        JobStage.PREPARATION,
        sourceJob.retryCount ?? 0,
        describeJobFailure(error),
      );
      batch.status = BatchStatus.FAILED;
      batch.failed = 1;
      await batch.save();
      return;
    }
    if (images.length === 0) {
      if (sourceJob) {
        const failure = describeJobFailure({ code: 'ORIGINAL_UNAVAILABLE' });
        await this.finishJob(
          sourceJob,
          JobStage.PREPARATION,
          sourceJob.retryCount ?? 0,
          failure,
        );
      }
      if (batch.status === BatchStatus.QUEUED && batch.total > 0) {
        batch.status = BatchStatus.FAILED;
        await batch.save();
        this.logger.error(
          `Lote ${batchId} sem imagens pendentes para processamento`,
        );
      }
      return;
    }

    let processedCount = 0;
    let failedCount = 0;
    const aiRequested =
      Boolean(batch.modelId) ||
      effects.some((effect) =>
        [
          AI_DETECTION_EFFECT,
          'object-detection',
          'remove-background',
          'upscale',
        ].includes(effect),
      );
    const model = batch.modelId ? String(batch.modelId) : 'default';

    for (const img of images) {
      const uploadJob =
        !batch.sourceImageId &&
        (await this.jobModel
          .findOne({
            imageId: img._id,
            batchId: batch._id,
            status: JobStatus.QUEUED,
          })
          .exec());
      const job = sourceJob || uploadJob || null;
      if (uploadJob) {
        await this.jobModel.updateOne(
          { _id: uploadJob._id },
          { $set: { status: JobStatus.RUNNING } },
        );
      }
      const notificationJobId = job?.jobId ?? String(img._id);
      let stage = JobStage.PREPARATION;
      const retries = { count: job?.retryCount ?? 0 };
      const run = <T>(operation: () => Promise<T>) =>
        job ? runJobStep(operation, retries) : operation();
      const setStage = async (next: JobStage) => {
        stage = next;
        if (job) {
          await run(async () =>
            this.jobModel.updateOne(
              { _id: job._id, status: JobStatus.RUNNING },
              { $set: { stage, retryCount: retries.count } },
            ),
          );
        }
      };

      const jobStartedAt = process.hrtime.bigint();
      let jobFailed = false;
      let failure: ReturnType<typeof describeJobFailure> | undefined;
      try {
        img.status = ImageStatus.PROCESSING;
        img.aiStatus = aiRequested
          ? ImageAiStatus.PENDING
          : ImageAiStatus.NOT_REQUESTED;
        await run(() => img.save());

        // Usuário é derivado da imagem, nunca do payload do evento.
        await this.notify({
          kind: 'processing.started',
          ownerId: String(img.ownerId ?? batch.ownerId ?? ''),
          jobId: notificationJobId,
          imageId: String(img._id),
          correlationId,
          params: { name: img.originalName },
          payload: {
            jobId: notificationJobId,
            imageId: String(img._id),
            status: 'running',
            startedAt: new Date().toISOString(),
            correlationId,
          },
        });

        const originalBuffer = await run(() =>
          this.storage.download(img.storageKey),
        );
        await setStage(JobStage.INFERENCE);

        const { processedBuffer, detections } = await run(() =>
          this.imageProcessor.processImage(
            originalBuffer,
            effects,
            batch.modelId,
            batch.backgroundModelId,
            batch.upscaleModelId,
            batch.parameters ?? batch.effectiveAiConfig?.parameters,
          ),
        );
        await setStage(JobStage.POSTPROCESSING);

        const processedKey = `processed/${String(img._id)}.webp`;

        await run(() =>
          this.storage.upload({
            storageKey: processedKey,
            content: processedBuffer,
            mimeType: 'image/webp',
          }),
        );

        const processedUrl = await run(() => this.storage.getUrl(processedKey));

        img.status = ImageStatus.DONE;
        img.processedKey = processedKey;
        img.processedUrl = processedUrl;
        if (batch.sourceImageId) {
          img.resultKey = processedKey;
          img.resultUrl = processedUrl;
          img.failureCode = undefined;
          img.failureReason = undefined;
          img.failedAt = undefined;
        }

        if (detections) {
          img.detections = detections as unknown as typeof img.detections;
        }
        if (aiRequested) img.aiStatus = ImageAiStatus.DONE;

        await run(() => img.save());

        if (this.jobModel) {
          await this.jobModel.updateOne(
            { batchId: batch._id },
            {
              $set: {
                status: JobStatus.COMPLETED,
                progress: 100,
                failureCode: null,
                failureReason: null,
              },
            },
          );
        }

        // Só notifica após o resultado estar persistido; falhas não chegam aqui.
        await this.notify({
          kind: 'processing.completed',
          ownerId: String(img.ownerId ?? batch.ownerId ?? ''),
          jobId: notificationJobId,
          imageId: String(img._id),
          correlationId,
          params: { name: img.originalName },
          payload: {
            jobId: notificationJobId,
            imageId: String(img._id),
            resultKeys: {
              processedKey,
              processedUrl,
              ...(img.detections ? { detections: img.detections } : {}),
            },
            completedAt: new Date().toISOString(),
          },
        });
        processedCount++;
      } catch (error) {
        jobFailed = true;
        failure = describeJobFailure(error);
        failedCount++;
        const errorMessage =
          error instanceof Error ? error.message : String(error);

        this.logger.error(
          `Falha ao processar imagem ${String(img._id)}: ${errorMessage}`,
        );
        img.status = ImageStatus.FAILED;
        img.failureCode = ImageFailureCode.PROCESSING_FAILED;
        img.failureReason = job ? failure.message : errorMessage;
        // A etapa de IA pedida não chegou a concluir.
        if (aiRequested) img.aiStatus = ImageAiStatus.FAILED;
        // Conta o prazo até a imagem ser considerada abandonada (job de expiração).
        img.failedAt = new Date();
        try {
          await img.save();
        } catch (saveError) {
          this.logger.error(
            `Falha ao persistir imagem ${String(img._id)}: ${
              saveError instanceof Error ? saveError.message : String(saveError)
            }`,
          );
        }

        if (this.jobModel) {
          try {
            await this.jobModel.updateOne(
              { batchId: batch._id },
              {
                $set: {
                  status: JobStatus.FAILED,
                  failureCode: ImageFailureCode.PROCESSING_FAILED,
                  failureReason: errorMessage,
                },
              },
            );
          } catch (jobSaveError) {
            this.logger.error(
              `Falha ao atualizar job do lote ${batchId}: ${
                jobSaveError instanceof Error
                  ? jobSaveError.message
                  : String(jobSaveError)
              }`,
            );
          }
        }
      } finally {
        try {
          this.metricsService.observeProcessing(
            model,
            Number(process.hrtime.bigint() - jobStartedAt) / 1e9,
            jobFailed,
          );
        } catch (metricsError) {
          this.logger.warn(
            `Falha ao registrar métrica da imagem ${String(img._id)}: ${
              metricsError instanceof Error
                ? metricsError.message
                : String(metricsError)
            }`,
          );
        }
      }
      if (job) {
        await this.finishJob(job, stage, retries.count, failure);
        if (failure) {
          await this.notify({
            kind: 'processing.failed',
            ownerId: String(img.ownerId ?? batch.ownerId ?? ''),
            jobId: notificationJobId,
            imageId: String(img._id),
            correlationId,
            params: { name: img.originalName, reason: failure.message },
            payload: {
              jobId: notificationJobId,
              imageId: String(img._id),
              failureCode: failure.code,
              failureMessage: failure.message,
              stage,
              name: img.originalName,
              reason: failure.message,
            },
          });
        }
      }
    }

    batch.processed = processedCount;
    batch.failed = failedCount;
    batch.status =
      sourceJob && failedCount > 0
        ? BatchStatus.FAILED
        : failedCount > 0
          ? BatchStatus.PARTIAL
          : BatchStatus.COMPLETED;
    await batch.save();

    // Conversão limpa para o EventPublisher
    await this.eventPublisher.publish('pixpro.images.events', {
      eventId: randomUUID(),
      type: 'ProcessingCompleted',
      version: 1,
      occurredAt: new Date(),
      correlationId,
      payload: {
        batchId: String(batch._id),
        status: batch.status,
        processed: batch.processed,
        failed: batch.failed,
      },
    } as unknown as Parameters<typeof this.eventPublisher.publish>[1]);
  }

  // Notificação é efeito colateral: indisponibilidade não pode falhar o job.
  private async notify(
    input: Parameters<NotificationsService['record']>[0],
  ): Promise<void> {
    try {
      await this.notifications.record(input);
    } catch (error) {
      this.logger.warn(
        `Falha ao registrar notificação ${input.kind} do job ${input.jobId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
