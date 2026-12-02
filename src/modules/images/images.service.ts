import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, SortOrder, Types } from 'mongoose';
import {
  GALLERY_INDEXES,
  Image,
  ImageDocument,
  normalizeImageName,
} from './schemas/image.schema';
import {
  ImageSortField,
  QueryImageDto,
  SortOrderValue,
} from './dto/query.image.dto';
import { SearchImageDto } from './dto/search.image.dto';
import { ImageAiStatus } from './enums/image-ai-status.enum';
import { ImageStatus } from './enums/image.status.enum';
import { isImageRetryable } from './image-retry.policy';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { Project, ProjectDocument } from '../projects/schemas/project.schema';
import { StorageObjectNotFoundError } from '../storage/errors/storage.errors';
import { StorageProvider } from '../storage/storage-provider.interface';
import { STORAGE_PROVIDER } from '../storage/storage.tokens';
import { Batch, BatchDocument } from '../batches/schemas/batch.schema';
import { BatchStatus } from '../batches/enums/batch.status.enum';
import { EventPublisher } from '../events/event-publisher';
import { AiModelCatalogueService } from '../processing/ai/ai-model-catalogue.service';
import { ProjectAiConfigService } from '../projects/ai-config/project-ai-config.service';
import { ProcessingParametersDto } from '../processing/dto/processing-parameters.dto';

export interface PaginatedImagesResponse {
  items: Pick<
    ImageDocument,
    | '_id'
    | 'originalName'
    | 'url'
    | 'processedUrl'
    | 'status'
    | 'createdAt'
    | 'folderId'
    | 'position'
    | 'failureCode'
    | 'failureReason'
    | 'failedAt'
    | 'expiredAt'
    | 'aiStatus'
    | 'sizeBytes'
  >[];
  page: number;
  limit: number;
  total: number;
}

/** Filtros efetivamente aplicados, como recebidos, para o cliente refletir na URL. */
export type ImageListFilters = Pick<
  QueryImageDto,
  | 'status'
  | 'aiStatus'
  | 'effect'
  | 'uploadedFrom'
  | 'uploadedTo'
  | 'projectId'
  | 'search'
>;

export interface ImageListSort {
  // `position` só aparece como padrão da listagem de um projeto (ordem manual).
  by: ImageSortField | 'position';
  order: SortOrderValue;
}

export interface ImageListResponse extends PaginatedImagesResponse {
  filters: ImageListFilters;
  sort: ImageListSort;
}

// Campos da galeria. Os de falha/expiração permitem ao front-end mostrar o
// estado da imagem em vez de uma miniatura quebrada.
export const GALLERY_IMAGE_FIELDS =
  '_id originalName url processedUrl status aiStatus effect detections sizeBytes createdAt projectId folderId position failureCode failureReason failedAt expiredAt storageConfirmedAt';

// Campo persistido usado por cada ordenação pública; todos têm índice com
// { ownerId, deleted } como prefixo.
const SORT_FIELD_MAP: Record<ImageSortField, string> = {
  name: 'searchName',
  createdAt: 'createdAt',
  size: 'sizeBytes',
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Converte o intervalo de upload em condição sobre createdAt (UTC). Uma data
 * sem hora em `to` cobre o dia inteiro, como espera um seletor de datas.
 */
function buildUploadedRange(
  from?: string,
  to?: string,
): Record<string, Date> | undefined {
  if (!from && !to) return undefined;
  const range: Record<string, Date> = {};
  if (from) range.$gte = new Date(from);
  if (to) {
    if (DATE_ONLY.test(to)) {
      range.$lt = new Date(new Date(to).getTime() + ONE_DAY_MS);
    } else {
      range.$lte = new Date(to);
    }
  }
  return range;
}

function pickActiveFilters(query: QueryImageDto): ImageListFilters {
  const filters: ImageListFilters = {
    status: query.status,
    aiStatus: query.aiStatus,
    effect: query.effect,
    uploadedFrom: query.uploadedFrom,
    uploadedTo: query.uploadedTo,
    projectId:
      query.projectId && Types.ObjectId.isValid(query.projectId)
        ? query.projectId
        : undefined,
    search: query.search || undefined,
  };
  return Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value !== undefined),
  ) as ImageListFilters;
}

function buildGalleryFilter(
  query: QueryImageDto,
  user: AuthUser,
  filters: ImageListFilters,
  searchTerm?: string,
): FilterQuery<ImageDocument> {
  const filter: FilterQuery<ImageDocument> = {
    deleted: false,
    ownerId: new Types.ObjectId(user.id),
  };
  if (filters.status) filter.status = filters.status;
  if (filters.aiStatus) {
    filter.aiStatus =
      filters.aiStatus === ImageAiStatus.NOT_REQUESTED
        ? { $in: [ImageAiStatus.NOT_REQUESTED, null] }
        : filters.aiStatus;
  }
  if (filters.effect) filter.effect = filters.effect;
  const uploadedRange = buildUploadedRange(
    filters.uploadedFrom,
    filters.uploadedTo,
  );
  if (uploadedRange) filter.createdAt = uploadedRange;
  if (filters.projectId) {
    filter.projectId = new Types.ObjectId(filters.projectId);
  }
  const prefix = searchTerm || filters.search;
  if (prefix) {
    filter.searchName = {
      $regex: new RegExp(`^${escapeRegex(normalizeImageName(prefix))}`),
    };
  }
  return filter;
}

@Injectable()
export class ImagesService {
  constructor(
    @InjectModel(Image.name) private readonly imageModel: Model<ImageDocument>,
    @InjectModel(Project.name)
    private readonly projectModel: Model<ProjectDocument>,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    @InjectModel(Batch.name) private readonly batchModel: Model<BatchDocument>,
    private readonly events: EventPublisher,
    private readonly catalogue: AiModelCatalogueService,
    private readonly aiConfig: ProjectAiConfigService,
  ) {}

  /**
   * Lista a galeria do usuário combinando os filtros com AND e ordenando no
   * MongoDB. Devolve também os filtros e a ordenação aplicados.
   */
  async findAllImages(
    query: QueryImageDto,
    user: AuthUser,
  ): Promise<ImageListResponse> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 10, 100);
    const filters = pickActiveFilters(query);
    const filter = buildGalleryFilter(query, user, filters);
    const sort = this.resolveSort(query, Boolean(filters.projectId));

    const totalItems = await this.imageModel.countDocuments(filter);
    const docs = await this.imageModel
      .find(filter)
      .sort(this.toMongoSort(sort))
      .skip((page - 1) * limit)
      .limit(limit)
      .select(GALLERY_IMAGE_FIELDS)
      .exec();

    return {
      items: docs,
      page,
      limit,
      total: totalItems,
      filters,
      sort,
    };
  }

  /** Sem sortBy, um projeto mantém a ordem manual e a galeria, as mais recentes primeiro. */
  private resolveSort(query: QueryImageDto, inProject: boolean): ImageListSort {
    if (query.sortBy) {
      return { by: query.sortBy, order: query.order ?? 'desc' };
    }
    if (inProject) return { by: 'position', order: 'asc' };
    return { by: 'createdAt', order: query.order ?? 'desc' };
  }

  /** Inclui _id como desempate para a paginação não repetir nem pular itens. */
  private toMongoSort(sort: ImageListSort): Record<string, SortOrder> {
    if (sort.by === 'position') return { position: 1, createdAt: 1, _id: 1 };
    const direction: SortOrder = sort.order === 'asc' ? 1 : -1;
    return { [SORT_FIELD_MAP[sort.by]]: direction, _id: direction };
  }

  /** Busca imagens próprias por prefixo normalizado do nome, usando o índice composto. */
  async searchImages(
    query: SearchImageDto,
    user: AuthUser,
  ): Promise<ImageListResponse> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 10, 100);
    const term = query.q.trim();
    const filters = { ...pickActiveFilters(query), search: term };
    const filter = buildGalleryFilter(query, user, filters, term);
    const sort: ImageListSort = query.sortBy
      ? this.resolveSort(query, Boolean(filters.projectId))
      : { by: 'name', order: query.order ?? 'asc' };

    const totalItems = await this.imageModel.countDocuments(filter);
    const galleryQuery = this.imageModel
      .find(filter)
      .sort(this.toMongoSort(sort))
      .skip((page - 1) * limit)
      .limit(limit)
      .select(GALLERY_IMAGE_FIELDS);
    if (sort.by === 'name') {
      galleryQuery.hint(GALLERY_INDEXES.byName);
    }
    const docs = await galleryQuery.exec();

    return {
      items: docs,
      page,
      limit,
      total: totalItems,
      filters,
      sort,
    };
  }

  /** Lista somente imagens não removidas do lote solicitado, aplicando paginação do Mongoose. */
  async findBatchImages(batchId: string, query: QueryImageDto, user: AuthUser) {
    const { page = 1, limit = 10, status } = query;
    const filter: FilterQuery<ImageDocument> = {
      batchId: new Types.ObjectId(batchId),
      deleted: false,
    };

    if (!user.roles.includes(Role.ADMIN)) {
      filter.ownerId = new Types.ObjectId(user.id);
    }
    if (status) filter.status = status;

    const totalItems = await this.imageModel.countDocuments(filter);
    const docs = await this.imageModel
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

  async findOneImage(id: string, user: AuthUser) {
    const image = await this.findReadableImage(id, user);
    const batch =
      !image.effect && image.batchId
        ? await this.batchModel
            .findOne({ _id: image.batchId, ownerId: image.ownerId })
            .select('effects')
            .exec()
        : null;
    return {
      ...image.toObject(),
      ...(batch?.effects[0] && { effect: batch.effects[0] }),
      originalKey: image.storageKey,
      resultKey: image.resultKey ?? image.processedKey,
      processingStatus: image.status,
      retryable: isImageRetryable(image),
      aiStages:
        image.aiStages ??
        (image.detections ? { objectDetection: ImageStatus.DONE } : undefined),
    };
  }

  async readArtifact(id: string, kind: string, user: AuthUser) {
    const image = await this.findReadableImage(id, user);
    const key =
      kind === 'original'
        ? image.storageKey
        : kind === 'processed'
          ? (image.resultKey ?? image.processedKey)
          : kind === 'preview'
            ? image.previewKey
            : undefined;
    if (!key) throw new NotFoundException('Arquivo da imagem não encontrado.');
    try {
      const content = await this.storage.download(key);
      const mimeType = kind === 'original' ? image.mimeType : 'image/webp';
      return {
        content,
        mimeType: ['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)
          ? mimeType
          : 'application/octet-stream',
      };
    } catch (error) {
      if (error instanceof StorageObjectNotFoundError) {
        throw new NotFoundException('Arquivo da imagem não encontrado.');
      }
      throw error;
    }
  }

  private async findReadableImage(
    id: string,
    user: AuthUser,
  ): Promise<ImageDocument> {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Imagem não encontrada.');

    const image = await this.imageModel.findOne({ _id: id, deleted: false });
    if (!image) throw new NotFoundException('Imagem não encontrada.');
    if (!user.roles.includes(Role.ADMIN) && String(image.ownerId) !== user.id) {
      throw new ForbiddenException('Você não tem acesso a esta imagem.');
    }

    return image;
  }

  async findImageForMutation(
    id: string,
    user: AuthUser,
  ): Promise<ImageDocument> {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Imagem não encontrada.');

    const filter: FilterQuery<ImageDocument> = { _id: id, deleted: false };
    if (!user.roles.includes(Role.ADMIN))
      filter.ownerId = new Types.ObjectId(user.id);

    const image = await this.imageModel.findOne(filter);
    if (!image) throw new NotFoundException('Imagem não encontrada.');
    return image;
  }

  /** Aplica apenas os metadados enviados e persiste o documento com o método save do Mongoose. */
  async updateImage(
    id: string,
    dto: {
      originalName?: string;
      status?: ImageStatus;
      projectId?: string | null;
      effect?: string;
    },
    user: AuthUser,
  ): Promise<ImageDocument> {
    const image = await this.findImageForMutation(id, user);
    if (dto.originalName) {
      image.originalName = dto.originalName.trim();
      image.searchName = normalizeImageName(image.originalName);
    }
    if (dto.status) image.status = dto.status;
    if (typeof dto.effect === 'string' && dto.effect.trim())
      image.effect = dto.effect.trim();
    if (
      dto.projectId === null ||
      (dto.projectId && Types.ObjectId.isValid(dto.projectId))
    ) {
      const projectId =
        dto.projectId === null ? null : new Types.ObjectId(dto.projectId);
      if (String(projectId) !== String(image.projectId ?? null)) {
        if (
          projectId &&
          !(await this.projectModel.exists({
            _id: projectId,
            ownerId: image.ownerId,
            deleted: false,
          }))
        ) {
          throw new NotFoundException('Projeto não encontrado.');
        }
        image.projectId = projectId;
        image.folderId = null;
      }
    }
    await image.save();
    return image;
  }

  /** Remove os arquivos, atualiza capas afetadas e exclui permanentemente a imagem. */
  async removeImage(id: string, user: AuthUser): Promise<void> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Imagem não encontrada.');
    }

    const filter: FilterQuery<ImageDocument> = { _id: id, deleted: false };
    if (!user.roles.includes(Role.ADMIN)) {
      filter.ownerId = new Types.ObjectId(user.id);
    }

    const image = await this.imageModel.findOne(filter);
    if (!image) {
      const existingImage = await this.imageModel.exists({
        _id: id,
        deleted: false,
      });
      if (existingImage) {
        throw new NotFoundException('Imagem não encontrada.');
      }
      return;
    }

    // Sinaliza a exclusão antes de apagar os objetos: o webhook de remoção que
    // o storage enviar não deve marcar a imagem como EXPIRED.
    await this.imageModel.updateOne(
      { _id: image._id },
      { $set: { deletionRequestedAt: new Date() } },
    );

    const storageKeys = [
      ...new Set([
        image.storageKey,
        image.processedKey,
        image.previewKey,
        image.resultKey,
      ]),
    ].filter((key): key is string => Boolean(key));
    for (const storageKey of storageKeys) {
      try {
        await this.storage.delete(storageKey);
      } catch (error) {
        if (!(error instanceof StorageObjectNotFoundError)) {
          await this.imageModel.updateOne(
            { _id: image._id },
            { $set: { deletionRequestedAt: null } },
          );
          throw error;
        }
      }
    }

    const projectsWithCover = await this.projectModel
      .find({ coverImageId: image._id, deleted: false })
      .exec();
    for (const project of projectsWithCover) {
      const firstRemainingImage = await this.imageModel
        .findOne({
          projectId: project._id,
          _id: { $ne: image._id },
          deleted: false,
        })
        .sort({ position: 1, createdAt: 1, _id: 1 })
        .exec();
      project.coverImageId = firstRemainingImage?._id ?? null;
      await project.save();
    }

    await this.imageModel.deleteOne({ _id: image._id });
  }

  /**
   * Marca a imagem como PROCESSING e salva o estado para indicar que deve ser reprocessada.
   * Imagens sem original no storage (EXPIRED ou upload ausente) exigem novo upload.
   */
  async reprocessImage(
    id: string,
    dto: ProcessingParametersDto | string | undefined,
    user: AuthUser,
  ): Promise<ImageDocument> {
    const input = typeof dto === 'string' ? { effect: dto } : (dto ?? {});
    const effect = input.effect ?? 'enhance';
    const image = await this.findImageForMutation(id, user);
    if (!isImageRetryable(image)) {
      throw new ConflictException(
        'O arquivo original não está mais disponível. Envie a imagem novamente.',
      );
    }
    if (effect === 'upscale') {
      return this.queueUpscale(image, input);
    }
    if (input.modelId || input.parameters) {
      const modelId =
        input.modelId ??
        this.catalogue.forOperation(
          effect === 'detect-objects' || effect === 'object-detection'
            ? 'detect-objects'
            : effect === 'remove-background'
              ? 'remove-background'
              : 'detect-objects',
        ).id;
      this.catalogue.validateParameters(modelId, input.parameters ?? {});
    }
    image.status = ImageStatus.PROCESSING;
    image.failureCode = undefined;
    image.failureReason = undefined;
    image.failedAt = undefined;
    image.effect = effect;
    await image.save();
    return image;
  }

  private async queueUpscale(
    image: ImageDocument,
    dto: ProcessingParametersDto,
  ): Promise<ImageDocument> {
    if (
      !image.projectId ||
      (image.status !== ImageStatus.DONE && image.status !== ImageStatus.FAILED)
    ) {
      throw new ConflictException(
        'Selecione uma imagem disponível em um projeto.',
      );
    }
    const projectId = String(image.projectId);
    if (dto.modelId && dto.parameters) {
      this.catalogue.validateParameters(dto.modelId, dto.parameters);
    } else if (dto.parameters) {
      const fallback = this.catalogue.forOperation('upscale');
      this.catalogue.validateParameters(fallback.id, dto.parameters);
    }
    let effective = dto.modelId
      ? await this.aiConfig.resolveForProject(projectId, {
          modelId: dto.modelId,
          parameters: dto.parameters,
          operation: 'upscale',
          ignoreProject: true,
        })
      : await this.aiConfig.resolveForProject(projectId, {
          operation: 'upscale',
          ignoreProjectParameters: true,
          ...(dto.parameters !== undefined && {
            parameters: dto.parameters,
          }),
        });
    if (effective.operation !== 'upscale') {
      const fallback = this.catalogue.forOperation('upscale');
      effective = await this.aiConfig.resolveForProject(projectId, {
        modelId: fallback.id,
        operation: 'upscale',
        ignoreProject: true,
      });
    }
    const model = effective.modelId
      ? this.catalogue.require(effective.modelId)
      : this.catalogue.forOperation('upscale');
    const parameters = this.catalogue.validateParameters(
      model.id,
      effective.parameters,
    );
    effective.parameters = parameters;
    const effects = ['upscale'];
    const batch = await this.batchModel.create({
      projectId: image.projectId,
      ownerId: image.ownerId,
      sourceImageId: image._id,
      effects,
      modelId: model.id,
      parameters,
      effectiveAiConfig: effective,
      total: 1,
    });
    const queued = await this.imageModel.findOneAndUpdate(
      {
        _id: image._id,
        deleted: false,
        status: image.status,
        updatedAt: image.updatedAt,
      },
      { $set: { status: ImageStatus.PROCESSING, effect: 'upscale' } },
      { new: true },
    );
    if (!queued) {
      await batch.deleteOne();
      throw new ConflictException(
        'A imagem foi alterada. Atualize a página e tente novamente.',
      );
    }
    try {
      await this.events.publish('pixpro.images.events', {
        version: 1,
        type: 'BatchQueued',
        payload: {
          batchId: String(batch._id),
          projectId: String(image.projectId),
          total: 1,
          effects,
        },
      });
    } catch (error) {
      const cancelled = await this.batchModel.deleteOne({
        _id: batch._id,
        status: BatchStatus.QUEUED,
      });
      if (cancelled.deletedCount) {
        await this.imageModel.updateOne(
          { _id: image._id, status: ImageStatus.PROCESSING },
          {
            $set: {
              status: image.status,
              ...(image.effect && { effect: image.effect }),
            },
            ...(!image.effect && { $unset: { effect: 1 } }),
          },
        );
      }
      throw error;
    }
    return queued;
  }
}
