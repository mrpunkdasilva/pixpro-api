import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model, Types } from 'mongoose';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { EventPublisher } from '../events/event-publisher';
import { isImageRetryable } from '../images/image-retry.policy';
import { ImagesService } from '../images/images.service';
import { Image, ImageDocument } from '../images/schemas/image.schema';
import { Batch, BatchDocument } from '../batches/schemas/batch.schema';
import { ImageFailureCode } from '../images/enums/image-failure-code.enum';
import { ImageStatus } from '../images/enums/image.status.enum';
import type { EffectiveAiConfig } from '../projects/ai-config/effective-ai-config';
import { ParameterValidatorService } from '../projects/ai-config/parameter-validator.service';
import { ProjectAiConfigService } from '../projects/ai-config/project-ai-config.service';
import {
  AiModelCatalogueService,
  AiOperation,
} from './ai/ai-model-catalogue.service';
import {
  JobListResponseDto,
  JobQueueItemDto,
  JobsStatusSummaryDto,
} from './dto/job-queue-response.dto';
import { JobResponseDto } from './dto/job-response.dto';
import { QueryJobsDto } from './dto/query-jobs.dto';
import { RetryJobDto } from './dto/retry-job.dto';
import { StartJobDto } from './dto/start-job.dto';
import { JobStage } from './enums/job-stage.enum';
import { JobStatus } from './enums/job-status.enum';
import { resolveJobFailureDetails } from './job-failure.mapper';
import {
  ACTIVE_JOB_STATUSES,
  Job,
  JobDocument,
  MAX_JOB_CHAIN_ATTEMPTS,
} from './schemas/job.schema';

export function resolveJobOperation(effect?: string): AiOperation | undefined {
  if (effect === 'detect-objects' || effect === 'object-detection') {
    return 'detect-objects';
  }
  if (effect === 'remove-background') return 'remove-background';
  if (effect === 'upscale') return 'upscale';
  return undefined;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  );
}

@Injectable()
export class JobsService {
  constructor(
    @InjectModel(Job.name) private readonly jobModel: Model<JobDocument>,
    private readonly images: ImagesService,
    private readonly events: EventPublisher,
    private readonly aiConfig: ProjectAiConfigService,
    private readonly validator: ParameterValidatorService,
    private readonly catalogue: AiModelCatalogueService,
    @InjectModel(Image.name) private readonly imageModel: Model<ImageDocument>,
    @InjectModel(Batch.name) private readonly batchModel: Model<BatchDocument>,
  ) {}

  async start(
    id: string,
    dto: StartJobDto,
    user: AuthUser,
  ): Promise<JobResponseDto> {
    const image = await this.images.findImageForMutation(id, user);
    if (!isImageRetryable(image)) {
      throw new ConflictException(
        'O arquivo original não está mais disponível. Envie a imagem novamente.',
      );
    }

    const active = await this.findActive(image._id);
    if (active) return this.respondToStart(active, true);

    const lastBatch =
      !dto.modelId && dto.parameters === undefined && image.batchId
        ? await this.batchModel
            .findOne({ _id: image.batchId, ownerId: image.ownerId })
            .exec()
        : null;
    const previous =
      lastBatch && (!dto.effect || lastBatch.effects.includes(dto.effect))
        ? lastBatch
        : null;
    const effect =
      dto.effect ?? previous?.effects[0] ?? image.effect ?? 'enhance';
    const effective = previous
      ? previous.effectiveAiConfig
      : await this.resolveEffective(image, dto, effect);
    let created = false;
    let job: JobDocument;
    try {
      job = await this.jobModel.create({
        jobId: randomUUID(),
        imageId: image._id,
        imageName: image.originalName,
        ownerId: image.ownerId,
        projectId: image.projectId ?? null,
        effect,
        ...(previous && {
          effects: previous.effects,
          backgroundModelId: previous.backgroundModelId,
          upscaleModelId: previous.upscaleModelId,
        }),
        modelId: previous?.modelId ?? effective?.modelId,
        parameters: previous?.parameters ?? effective?.parameters ?? {},
        effectiveAiConfig: effective,
        status: JobStatus.QUEUED,
        stage: JobStage.PREPARATION,
        correlationId: randomUUID(),
      });
      created = true;
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const existing = await this.findActive(image._id);
      if (!existing) throw error;
      job = existing;
    }

    return this.respondToStart(job, !created);
  }

  private respondToStart(
    job: JobDocument,
    duplicate: boolean,
  ): Promise<JobResponseDto> {
    return job.batchId
      ? Promise.resolve(this.toResponse(job, duplicate, false))
      : this.publishAndRespond(job, duplicate, false);
  }

  async list(user: AuthUser): Promise<JobResponseDto[]> {
    const ownerId = new Types.ObjectId(user.id);
    await this.recoverFailedUploads(ownerId);
    const jobs = await this.jobModel
      .find({ ownerId })
      .sort({ createdAt: -1 })
      .exec();
    const retryIds = new Map(
      jobs
        .filter((job) => job.retryOf)
        .map((job) => [String(job.retryOf), job.jobId]),
    );
    return jobs.map((job) => ({
      ...this.toResponse(job, false),
      ...(retryIds.has(String(job._id)) && {
        retryJobId: retryIds.get(String(job._id)),
      }),
    }));
  }

  private async recoverFailedUploads(ownerId: Types.ObjectId): Promise<void> {
    const images = await this.imageModel
      .find({
        ownerId,
        deleted: false,
        status: ImageStatus.FAILED,
        failureCode: ImageFailureCode.PROCESSING_FAILED,
        batchId: { $ne: null },
      })
      .select('batchId originalName createdAt failedAt')
      .exec();
    if (images.length === 0) return;

    const batches = await this.batchModel
      .find({
        _id: { $in: images.map((image) => image.batchId) },
        ownerId,
        sourceImageId: null,
      })
      .exec();
    const byId = new Map(batches.map((batch) => [String(batch._id), batch]));
    const updates = images.flatMap((image) => {
      const batch = byId.get(String(image.batchId));
      if (!batch) return [];
      return [
        {
          updateOne: {
            filter: { _id: image._id },
            update: {
              $setOnInsert: {
                jobId: randomUUID(),
                correlationId: randomUUID(),
                imageId: image._id,
                imageName: image.originalName,
                ownerId,
                projectId: batch.projectId,
                batchId: batch._id,
                effect: batch.effects[0] ?? 'enhance',
                effects: batch.effects,
                modelId: batch.modelId,
                backgroundModelId: batch.backgroundModelId,
                upscaleModelId: batch.upscaleModelId,
                parameters: batch.parameters ?? {},
                effectiveAiConfig: batch.effectiveAiConfig,
                status: JobStatus.FAILED,
                stage: JobStage.UNKNOWN,
                failureCode: 'PROCESSING_FAILED',
                failureMessage:
                  'O processamento do envio falhou. Tente novamente com a configuração original.',
                failedAt: image.failedAt ?? image.createdAt,
                createdAt: image.createdAt,
                updatedAt: image.failedAt ?? image.createdAt,
              },
            },
            upsert: true,
            timestamps: false as const,
          },
        },
      ];
    });
    if (updates.length > 0)
      await this.jobModel.bulkWrite(updates, { ordered: false });
  }

  async get(jobId: string, user: AuthUser): Promise<JobResponseDto> {
    const job = await this.findOwned(jobId, user);
    const retry =
      job.status === JobStatus.FAILED ? await this.findRetry(job) : null;
    return {
      ...this.toResponse(job, false),
      ...(retry && { retryJobId: retry.jobId }),
    };
  }

  async retry(jobId: string, user: AuthUser): Promise<JobResponseDto> {
    const failed = await this.findOwned(jobId, user);
    if (failed.status !== JobStatus.FAILED) {
      throw new ConflictException(
        'Somente jobs com falha podem ser repetidos.',
      );
    }

    const image = await this.images.findImageForMutation(
      String(failed.imageId),
      user,
    );
    if (!isImageRetryable(image)) {
      throw new ConflictException(
        'O arquivo original não está mais disponível. Envie a imagem novamente.',
      );
    }

    const previousRetry = await this.findRetry(failed);
    if (previousRetry) return this.respondToRetry(previousRetry);
    if (await this.findActive(failed.imageId)) {
      const concurrentRetry = await this.findRetry(failed);
      if (concurrentRetry) return this.respondToRetry(concurrentRetry);
      throw new ConflictException('Já existe um job ativo para a imagem.');
    }

    let job: JobDocument;
    try {
      job = await this.jobModel.create({
        jobId: randomUUID(),
        retryOf: failed._id,
        imageId: failed.imageId,
        imageName: image.originalName,
        ownerId: failed.ownerId,
        projectId: failed.projectId,
        effect: failed.effect,
        effects: failed.effects,
        backgroundModelId: failed.backgroundModelId,
        upscaleModelId: failed.upscaleModelId,
        modelId: failed.modelId,
        parameters: failed.parameters,
        effectiveAiConfig: failed.effectiveAiConfig,
        status: JobStatus.QUEUED,
        stage: JobStage.PREPARATION,
        correlationId: randomUUID(),
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const existing = await this.findRetry(failed);
      if (existing) return this.respondToRetry(existing);
      throw new ConflictException('Já existe um job ativo para a imagem.');
    }
    return this.publishAndRespond(job, false);
  }

  private respondToRetry(job: JobDocument): Promise<JobResponseDto> {
    return job.status === JobStatus.QUEUED
      ? this.publishAndRespond(job, true)
      : Promise.resolve(this.toResponse(job, true));
  }

  private findRetry(job: JobDocument): Promise<JobDocument | null> {
    return this.jobModel.findOne({ retryOf: job._id }).exec();
  }

  private async findOwned(jobId: string, user: AuthUser): Promise<JobDocument> {
    const job = await this.jobModel
      .findOne({ jobId, ownerId: new Types.ObjectId(user.id) })
      .exec();
    if (!job) throw new NotFoundException('Job não encontrado.');
    return job;
  }

  async listJobs(
    query: QueryJobsDto,
    user: AuthUser,
  ): Promise<JobListResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const ownerObjectId = new Types.ObjectId(user.id);

    const baseFilter: Record<string, unknown> = { ownerId: ownerObjectId };
    if (query.imageId) {
      baseFilter.imageId = new Types.ObjectId(query.imageId);
    }

    const listFilter: Record<string, unknown> = {
      ...baseFilter,
      ...(query.status ? { status: query.status } : {}),
    };

    const [docs, total, summaryAgg] = await Promise.all([
      this.jobModel
        .find(listFilter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .exec(),
      this.jobModel.countDocuments(listFilter).exec(),
      this.jobModel
        .aggregate<{ _id: JobStatus; count: number }>([
          { $match: baseFilter },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ])
        .exec(),
    ]);

    const summary: JobsStatusSummaryDto = {
      queued: 0,
      running: 0,
      completed: 0,
      failed: 0,
    };
    for (const row of summaryAgg) {
      if (row._id in summary) {
        summary[row._id] = row.count;
      }
    }

    const queuePositions = await this.computeQueuePositions(docs);
    const items = docs.map((doc) =>
      this.toQueueItem(doc, false, queuePositions.get(String(doc._id)) ?? null),
    );

    return { items, page, limit, total, summary };
  }

  async retry(
    id: string,
    dto: RetryJobDto,
    user: AuthUser,
  ): Promise<JobQueueItemDto> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Job não encontrado.');
    }

    const ownerObjectId = new Types.ObjectId(user.id);
    const original = await this.jobModel
      .findOne({ _id: new Types.ObjectId(id), ownerId: ownerObjectId })
      .exec();
    if (!original) {
      throw new NotFoundException('Job não encontrado.');
    }

    if (ACTIVE_JOB_STATUSES.includes(original.status)) {
      throw new ConflictException(
        'Não é possível reprocessar um job que ainda está na fila ou em execução.',
      );
    }

    const image = await this.images.findImageForMutation(
      String(original.imageId),
      user,
    );
    if (!isImageRetryable(image)) {
      throw new ConflictException(
        'O arquivo original não está mais disponível. Envie a imagem novamente.',
      );
    }

    const activeForImage = await this.findActive(original.imageId);
    if (activeForImage) {
      throw new ConflictException(
        'Já existe um job ativo em andamento para esta imagem.',
      );
    }

    const rootJobId = original.rootJobId ?? original._id;
    const chainCount = await this.jobModel
      .countDocuments({
        ownerId: ownerObjectId,
        $or: [{ _id: rootJobId }, { rootJobId }],
      })
      .exec();

    if (chainCount >= MAX_JOB_CHAIN_ATTEMPTS) {
      throw new UnprocessableEntityException(
        `Limite máximo de ${MAX_JOB_CHAIN_ATTEMPTS} tentativas por cadeia de processamento atingido.`,
      );
    }

    const effect = dto.effect ?? original.effect;
    const mergedDto: StartJobDto = {
      effect,
      ...(dto.modelId !== undefined
        ? { modelId: dto.modelId }
        : original.modelId
          ? { modelId: original.modelId }
          : {}),
      ...(dto.parameters !== undefined
        ? { parameters: dto.parameters }
        : { parameters: original.parameters }),
    };

    const effective = await this.resolveEffective(image, mergedDto, effect);

    const nextJob = await this.jobModel.create({
      jobId: randomUUID(),
      imageId: original.imageId,
      ownerId: original.ownerId,
      projectId: original.projectId ?? null,
      effect,
      modelId: effective.modelId,
      parameters: effective.parameters,
      effectiveAiConfig: effective,
      status: JobStatus.QUEUED,
      stage: JobStage.PREPARATION,
      rootJobId,
      parentJobId: original._id,
      attempt: chainCount + 1,
      correlationId: randomUUID(),
    });

    await this.publishAndRespond(nextJob, false);
    const positions = await this.computeQueuePositions([nextJob]);
    return this.toQueueItem(
      nextJob,
      false,
      positions.get(String(nextJob._id)) ?? null,
    );
  }

  private findActive(imageId: Types.ObjectId): Promise<JobDocument | null> {
    return this.jobModel
      .findOne({
        imageId,
        status: { $in: [...ACTIVE_JOB_STATUSES] },
      })
      .exec();
  }

  private async computeQueuePositions(
    docs: JobDocument[],
  ): Promise<Map<string, number>> {
    const queuedDocs = docs.filter((doc) => doc.status === JobStatus.QUEUED);
    const positions = new Map<string, number>();
    if (queuedDocs.length === 0) return positions;

    const results = await Promise.all(
      queuedDocs.map(async (doc) => {
        const ahead = await this.jobModel
          .countDocuments({
            status: JobStatus.QUEUED,
            $or: [
              { createdAt: { $lt: doc.createdAt } },
              { createdAt: doc.createdAt, _id: { $lt: doc._id } },
            ],
          })
          .exec();
        return [String(doc._id), ahead + 1] as const;
      }),
    );

    for (const [jobKey, position] of results) {
      positions.set(jobKey, position);
    }
    return positions;
  }

  private toQueueItem(
    job: JobDocument,
    duplicate: boolean,
    queuePosition: number | null,
  ): JobQueueItemDto {
    const failure =
      job.status === JobStatus.FAILED
        ? resolveJobFailureDetails(job.failureCode, job.failureReason)
        : null;

    return {
      id: String(job._id),
      jobId: job.jobId,
      imageId: String(job.imageId),
      effect: job.effect,
      modelId: job.modelId ?? null,
      status: job.status,
      stage: job.stage,
      parameters: job.parameters,
      effectiveAiConfig: job.effectiveAiConfig ?? null,
      correlationId: job.correlationId,
      duplicate,
      progress: job.progress ?? 0,
      attempt: job.attempt ?? 1,
      createdAt: job.createdAt,
      rootJobId: job.rootJobId ? String(job.rootJobId) : String(job._id),
      parentJobId: job.parentJobId ? String(job.parentJobId) : null,
      queuePosition: job.status === JobStatus.QUEUED ? queuePosition : null,
      failureReason: failure?.failureReason ?? null,
      suggestedAction: failure?.suggestedAction ?? null,
    };
  }

  private async resolveEffective(
    image: ImageDocument,
    dto: StartJobDto,
    effect: string,
  ): Promise<EffectiveAiConfig> {
    const operation = resolveJobOperation(effect);
    const stored = image.projectId
      ? await this.aiConfig.getStored(String(image.projectId))
      : { modelId: null, parameters: {} };
    const validationModel = dto.modelId
      ? this.catalogue.find(dto.modelId)
      : operation
        ? this.catalogue.findForOperation(operation)
        : stored.modelId
          ? this.catalogue.find(stored.modelId)
          : this.catalogue.findDefault();
    if (validationModel && dto.parameters !== undefined) {
      this.catalogue.validateParameters(validationModel.id, dto.parameters);
    }

    const input = {
      ...(dto.modelId !== undefined && { modelId: dto.modelId }),
      ...(dto.parameters !== undefined && { parameters: dto.parameters }),
      ...(operation ? { operation } : {}),
    };
    if (image.projectId) {
      return this.aiConfig.resolveForProject(String(image.projectId), input);
    }

    const resolution = this.validator.resolveEffective({
      ...input,
      project: { modelId: null, parameters: {} },
      source: 'request',
    });
    if (resolution.errors.length > 0) {
      throw new BadRequestException({
        message: 'Configuração de IA inválida.',
        errors: resolution.errors,
      });
    }
    return resolution.effective;
  }

  private async publishAndRespond(
    job: JobDocument,
    duplicate: boolean,
    includeDetails = true,
  ): Promise<JobResponseDto> {
    // O handler é idempotente: republish em duplicata cobre a corrida em que o
    // publish da primeira chamada falha e remove o job recém-criado.
    try {
      await this.events.publish('pixpro.images.events', {
        eventId: randomUUID(),
        version: 1,
        type: 'processing.requested',
        occurredAt: new Date().toISOString(),
        payload: {
          jobId: job.jobId,
          imageId: String(job.imageId),
          ownerId: String(job.ownerId),
          ...(job.projectId && { projectId: String(job.projectId) }),
          modelId: job.modelId ?? null,
          effect: job.effect,
          parameters: job.parameters,
          duplicate,
          correlationId: job.correlationId,
        },
      });
    } catch (error) {
      if (!duplicate && !job.retryOf) {
        await this.jobModel.deleteOne({
          _id: job._id,
          status: JobStatus.QUEUED,
        });
      }
      throw error;
    }

    return this.toResponse(job, duplicate, includeDetails);
  }

  private toResponse(
    job: JobDocument,
    duplicate: boolean,
    includeDetails = true,
  ): JobResponseDto {
    return {
      id: String(job._id),
      jobId: job.jobId,
      imageId: String(job.imageId),
      effect: job.effect,
      modelId: job.modelId ?? null,
      status: job.status,
      stage: job.stage,
      parameters: job.parameters,
      effectiveAiConfig: job.effectiveAiConfig ?? null,
      correlationId: job.correlationId,
      ...(includeDetails && {
        ...(job.imageName && { imageName: job.imageName }),
        ...(job.projectId && { projectId: String(job.projectId) }),
        ...(job.failureCode && { failureCode: job.failureCode }),
        ...(job.failureMessage && { failureMessage: job.failureMessage }),
        ...(job.failedAt && { failedAt: job.failedAt }),
        ...(job.retryCount !== undefined && { retryCount: job.retryCount }),
      }),
      duplicate,
      progress: job.progress ?? 0,
      attempt: job.attempt ?? 1,
      createdAt: job.createdAt,
    };
  }
}
