import 'multer';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { FilterQuery, Model, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { extname } from 'path';
import { STORAGE_PROVIDER } from '../storage/storage.tokens';
import { Batch, BatchDocument } from './schemas/batch.schema';
import {
  Image,
  ImageDocument,
  normalizeImageName,
} from '../images/schemas/image.schema';
import { CreateBatchDto } from './dto/create.batch.dto';
import { QueryBatchDto } from './dto/query.batch.dto';
import { EventPublisher } from '../events/event-publisher';
import { ProjectsService } from '../projects/projects.service';
import { ProjectAiConfigService } from '../projects/ai-config/project-ai-config.service';
import { ParameterValidatorService } from '../projects/ai-config/parameter-validator.service';
import { StorageProvider } from '../storage/storage-provider.interface';
import { Job, JobDocument } from '../processing/schemas/job.schema';
import { JobStage } from '../processing/enums/job-stage.enum';
import { JobStatus } from '../processing/enums/job-status.enum';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  AI_OPERATIONS,
  AiModelCatalogueService,
} from '../processing/ai/ai-model-catalogue.service';

@Injectable()
export class BatchesService {
  private readonly topic: string;

  constructor(
    @InjectModel(Batch.name) private readonly batchModel: Model<BatchDocument>,
    @InjectModel(Image.name) private readonly imageModel: Model<ImageDocument>,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    private readonly projectsService: ProjectsService,
    private readonly events: EventPublisher,
    config: ConfigService,
    private readonly catalogue: AiModelCatalogueService,
    private readonly aiConfig: ProjectAiConfigService,
    private readonly parameterValidator: ParameterValidatorService,
    @InjectModel(Job.name) private readonly jobModel: Model<JobDocument>,
  ) {
    this.topic = config.getOrThrow<string>('KAFKA_IMAGES_TOPIC');
  }

  /**
   * Cria o lote, persiste cada imagem no storage e publica eventos para processamento.
   * O projeto é validado pelo serviço de domínio antes de qualquer upload.
   */
  async createBatch(
    projectId: string,
    dto: CreateBatchDto,
    files: Express.Multer.File[],
    user: AuthUser,
  ) {
    await this.projectsService.findOne(projectId, user);
    const storedAiConfig = await this.aiConfig.getStored(projectId);
    const effects = dto.effects.map((effect) =>
      effect === 'object-detection' ? 'detect-objects' : effect,
    );
    const operations = AI_OPERATIONS.filter((operation) =>
      effects.includes(operation),
    );
    if (dto.modelId !== undefined && dto.parameters !== undefined) {
      this.catalogue.validateParameters(dto.modelId, dto.parameters);
    } else if (dto.parameters !== undefined) {
      const candidateModelId =
        storedAiConfig.modelId ??
        (operations[0]
          ? this.catalogue.findForOperation(operations[0])?.id
          : this.catalogue.findDefault()?.id);
      if (candidateModelId) {
        this.catalogue.validateParameters(candidateModelId, dto.parameters);
      }
    }
    const resolution = this.parameterValidator.resolveEffective({
      modelId: dto.modelId,
      parameters: dto.parameters,
      project: storedAiConfig,
      operation: operations[0],
      source: 'request',
    });
    if (resolution.errors.length > 0) {
      const message =
        resolution.errors.length === 1 &&
        resolution.errors[0].field === 'modelId'
          ? resolution.errors[0].reason
          : 'Configuração de IA inválida.';
      throw new BadRequestException({
        message,
        errors: resolution.errors,
      });
    }
    const normalizedParameters = resolution.effective.modelId
      ? this.catalogue.validateParameters(
          resolution.effective.modelId,
          resolution.effective.parameters,
        )
      : {};
    resolution.effective.parameters = normalizedParameters;
    const hasAiConfig =
      dto.modelId !== undefined ||
      storedAiConfig.modelId !== null ||
      Object.keys(storedAiConfig.parameters).length > 0;
    const selected =
      resolution.effective.modelId && (hasAiConfig || operations.length > 0)
        ? this.catalogue.require(resolution.effective.modelId)
        : undefined;
    if (
      selected &&
      !operations.includes(selected.operation) &&
      !(selected.operation === 'detect-objects' && operations.length === 0)
    ) {
      const reason = 'Modelo de IA incompatível com a operação solicitada.';
      throw new BadRequestException({
        message: reason,
        errors: [{ field: 'modelId', reason }],
      });
    }
    const byOperation = operations.map((operation) =>
      selected?.operation === operation
        ? selected
        : this.catalogue.forOperation(operation),
    );
    const models = selected
      ? [selected, ...byOperation.filter(({ id }) => id !== selected.id)]
      : byOperation;
    const [model = selected] = models;
    const background = byOperation.find(
      ({ operation }) => operation === 'remove-background',
    );
    const upscale = byOperation.find(
      ({ operation }) => operation === 'upscale',
    );

    const projectObjectId = new Types.ObjectId(projectId);
    const batch = await new this.batchModel({
      projectId: projectObjectId,
      ownerId: new Types.ObjectId(user.id),
      effects,
      ...(model && { modelId: model.id }),
      ...(model && { parameters: normalizedParameters }),
      ...(background && { backgroundModelId: background.id }),
      ...(upscale && { upscaleModelId: upscale.id }),
      ...(model && { effectiveAiConfig: resolution.effective }),
      total: files.length,
    }).save();

    const lastImage = await this.imageModel
      .findOne({ projectId: projectObjectId, deleted: false })
      .sort({ position: -1 })
      .select('position')
      .exec();
    let nextPosition = (lastImage?.position ?? -1) + 1;

    for (const file of files) {
      const storageKey = `projects/${projectId}/batches/${batch._id}/${randomUUID()}${extname(file.originalname)}`;

      await this.storage.upload({
        storageKey,
        content: file.buffer,
        mimeType: file.mimetype,
      });

      const url = await this.storage.getUrl(storageKey);

      const image = await new this.imageModel({
        projectId: new Types.ObjectId(projectId),
        batchId: batch._id,
        ownerId: new Types.ObjectId(user.id),
        originalName: file.originalname,
        searchName: normalizeImageName(file.originalname),
        mimeType: file.mimetype,
        ...(operations.includes('upscale') && { effect: 'upscale' }),
        sizeBytes: file.size,
        storageKey,
        url,
        position: nextPosition,
      }).save();
      nextPosition += 1;

      await this.jobModel.create({
        _id: image._id,
        jobId: randomUUID(),
        correlationId: randomUUID(),
        batchId: batch._id,
        imageId: image._id,
        imageName: image.originalName,
        ownerId: image.ownerId,
        projectId: image.projectId,
        effect: effects[0] ?? 'enhance',
        effects,
        modelId: batch.modelId,
        backgroundModelId: batch.backgroundModelId,
        upscaleModelId: batch.upscaleModelId,
        parameters: batch.parameters,
        effectiveAiConfig: batch.effectiveAiConfig,
        status: JobStatus.QUEUED,
        stage: JobStage.PREPARATION,
      });

      await this.events.publish(this.topic, {
        version: 1,
        type: 'ImageUploaded',
        payload: {
          imageId: image._id.toString(),
          batchId: batch._id.toString(),
          projectId,
          storageKey,
        },
      });
    }

    await this.events.publish(this.topic, {
      version: 1,
      type: 'BatchQueued',
      payload: {
        batchId: batch._id.toString(),
        projectId,
        total: files.length,
        effects,
      },
    });

    return { batchId: batch._id.toString() };
  }

  /** Filtra por projeto/status e usa os operadores de paginação do Mongoose para limitar o resultado. */
  async findAllBatches(
    projectId: string,
    query: QueryBatchDto,
    user: AuthUser,
  ) {
    await this.projectsService.findOne(projectId, user);

    const { page = 1, limit = 10, status } = query;

    const filter: FilterQuery<BatchDocument> = {
      projectId: new Types.ObjectId(projectId),
    };

    if (status) {
      filter.status = status;
    }

    const totalItems = await this.batchModel.countDocuments(filter);
    const docs = await this.batchModel
      .find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .exec();

    return {
      items: docs,
      totalItems,
      totalPages: Math.ceil(totalItems / limit),
      currentPage: page,
    };
  }

  /** Busca um lote pelo ID, restringindo usuários comuns aos próprios registros. */
  async findOneBatch(id: string, user: AuthUser) {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Lote não encontrado.');
    }

    const filter: FilterQuery<BatchDocument> = { _id: id };

    if (!user.roles.includes(Role.ADMIN)) {
      filter.ownerId = new Types.ObjectId(user.id);
    }

    const batch = await this.batchModel.findOne(filter);
    if (!batch) {
      throw new NotFoundException('Lote não encontrado.');
    }

    return batch;
  }
}
