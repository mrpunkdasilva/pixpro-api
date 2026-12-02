import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, SortOrder, Types } from 'mongoose';
import { Project, ProjectDocument } from './schemas/project.schema';
import { CreateProjectDto } from './dto/create.project.dto';
import { UpdateProjectDto } from './dto/update.project.dto';
import { DeleteProjectDto } from './dto/delete.project.dto';
import { QueryProjectDto } from './dto/query.project.dto';
import { AddProjectImagesDto } from './dto/add-project-images.dto';
import { SetProjectCoverDto } from './dto/set-project-cover.dto';
import { ReorderProjectImagesDto } from './dto/reorder-project-images.dto';
import { EventPublisher } from '../events/event-publisher';
import { Batch, BatchDocument } from '../batches/schemas/batch.schema';
import { BatchStatus } from '../batches/enums/batch.status.enum';
import { Image, ImageDocument } from '../images/schemas/image.schema';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';

export const PROJECTS_TOPIC = 'projects';
export const PROJECT_CREATED = 'project.created';
export const PROJECT_UPDATED = 'project.updated';
export const PROJECT_DELETED = 'project.deleted';
export const PROJECT_IMAGES_ADDED = 'project.images_added';
export const MAX_PROJECT_IMAGES = 200;

export interface ProjectResponse {
  id: string;
  name: string;
  description: string | null;
  ownerId: string;
  coverImageId: string | null;
  coverUrl: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaginatedProjectsResponse {
  items: ProjectResponse[];
  totalItems: number;
  totalPages: number;
  currentPage: number;
}

export interface AddProjectImagesResponse {
  projectId: string;
  imageCount: number;
}

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    @InjectModel(Project.name)
    private readonly projectModel: Model<ProjectDocument>,
    @InjectModel(Batch.name) private readonly batchModel: Model<BatchDocument>,
    @InjectModel(Image.name) private readonly imageModel: Model<ImageDocument>,
    // Sempre injetado pelo Nest (EventsModule); @Optional mantém compatível
    // quem constrói o service sem publisher.
    @Optional() private readonly events?: EventPublisher,
  ) {}

  /** Persiste um projeto associado ao usuário e converte o documento para o contrato da API. */
  async create(
    dto: CreateProjectDto,
    user: AuthUser,
  ): Promise<ProjectResponse> {
    const created = await new this.projectModel({
      name: dto.name,
      description: dto.description ?? null,
      ownerId: new Types.ObjectId(user.id),
      deleted: false,
    }).save();

    await this.publishProjectCreated(
      created._id.toString(),
      user.id,
      created.name,
    );

    return this.toResponse(created, null);
  }

  /** Monta uma busca paginada com escopo de acesso, filtros e ordenação configurável. */
  async findAll(
    query: QueryProjectDto,
    user: AuthUser,
  ): Promise<PaginatedProjectsResponse> {
    const {
      page = 1,
      limit = 10,
      sortBy = 'createdAt',
      order = 'desc',
      search,
      status,
    } = query;

    const filter: FilterQuery<ProjectDocument> = { deleted: false };

    if (!user.roles.includes(Role.ADMIN)) {
      filter.ownerId = new Types.ObjectId(user.id);
    }

    if (status) {
      filter.status = status;
    }

    if (search) {
      const regex = new RegExp(
        search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        'i',
      );
      filter.$or = [{ name: regex }, { description: regex }];
    }

    const totalItems = await this.projectModel.countDocuments(filter);
    const offset = (page - 1) * limit;

    const sortField = sortBy === 'id' ? '_id' : sortBy;
    const sortOptions: Record<string, SortOrder> = {
      [sortField]: order === 'asc' ? 1 : -1,
    };
    if (sortBy !== 'id') sortOptions._id = 1;

    const docs = await this.projectModel
      .find(filter)
      .sort(sortOptions)
      .skip(offset)
      .limit(limit)
      .exec();

    const coverUrls = await this.loadCoverUrls(
      docs
        .map((doc) => doc.coverImageId)
        .filter((id): id is Types.ObjectId => Boolean(id)),
    );

    return {
      items: docs.map((doc) =>
        this.toResponse(
          doc,
          coverUrls.get(doc.coverImageId?.toString() ?? '') ?? null,
        ),
      ),
      totalItems,
      totalPages: Math.ceil(totalItems / limit),
      currentPage: page,
    };
  }

  /** Resolve um projeto acessível e expõe somente os campos públicos da resposta. */
  async findOne(id: string, user: AuthUser): Promise<ProjectResponse> {
    const project = await this.findProjectWithAccess(id, user);
    const coverUrl = await this.resolveCoverUrl(project.coverImageId);
    return this.toResponse(project, coverUrl);
  }

  async update(
    id: string,
    dto: UpdateProjectDto,
    user: AuthUser,
  ): Promise<ProjectResponse> {
    await this.findProjectForWrite(id, user);

    const updated = await this.projectModel.findOneAndUpdate(
      { _id: id, deleted: false },
      { $set: dto },
      { new: true, runValidators: true },
    );

    if (!updated) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    await this.publishProjectUpdated(
      updated._id.toString(),
      updated.ownerId.toString(),
      updated.name,
      updated.description ?? null,
    );

    const coverUrl = await this.resolveCoverUrl(updated.coverImageId);
    return this.toResponse(updated, coverUrl);
  }

  /**
   * Associa imagens da galeria ao projeto, validando acesso, propriedade,
   * duplicidade e o limite máximo antes de atualizar os documentos.
   */
  async addImages(
    id: string,
    dto: AddProjectImagesDto,
    user: AuthUser,
  ): Promise<AddProjectImagesResponse> {
    const project = await this.findProjectForWrite(id, user);
    const imageIds = [...new Set(dto.imageIds)];
    const objectIds = imageIds.map((imageId) => new Types.ObjectId(imageId));

    const images = await this.imageModel
      .find({ _id: { $in: objectIds }, deleted: false })
      .select('_id ownerId projectId')
      .exec();

    const foundIds = new Set(images.map((image) => image._id.toString()));
    const missingIds = imageIds.filter((imageId) => !foundIds.has(imageId));
    if (missingIds.length > 0) {
      throw new NotFoundException(
        `Imagens não encontradas: ${missingIds.join(', ')}.`,
      );
    }

    const foreignIds = images
      .filter((image) => image.ownerId.toString() !== user.id)
      .map((image) => image._id.toString());
    if (foreignIds.length > 0) {
      throw new ForbiddenException(
        `Você não tem permissão para adicionar imagens de outro usuário: ${foreignIds.join(', ')}.`,
      );
    }

    const duplicateIds = images
      .filter((image) => image.projectId?.toString() === project._id.toString())
      .map((image) => image._id.toString());
    if (duplicateIds.length > 0) {
      const message = `Imagens já adicionadas ao projeto: ${duplicateIds.join(', ')}.`;
      throw new BadRequestException({
        message,
        errors: [{ field: 'imageIds', reason: message }],
      });
    }

    const currentCount = await this.imageModel.countDocuments({
      projectId: project._id,
      deleted: false,
    });
    if (currentCount + imageIds.length > MAX_PROJECT_IMAGES) {
      const message = `O projeto pode ter no máximo ${MAX_PROJECT_IMAGES} imagens.`;
      throw new BadRequestException({
        message,
        errors: [{ field: 'imageIds', reason: message }],
      });
    }

    await this.imageModel.updateMany(
      {
        _id: { $in: objectIds },
        ownerId: new Types.ObjectId(user.id),
        deleted: false,
      },
      { $set: { projectId: project._id } },
    );

    const startPosition = await this.nextProjectImagePosition(project._id);
    await this.imageModel.bulkWrite(
      objectIds.map((imageId, position) => ({
        updateOne: {
          filter: {
            _id: imageId,
            projectId: project._id,
            deleted: false,
          },
          update: { $set: { position: startPosition + position } },
        },
      })),
    );

    const imageCount = await this.imageModel.countDocuments({
      projectId: project._id,
      deleted: false,
    });

    await this.publishProjectImagesAdded(
      project._id.toString(),
      project.ownerId.toString(),
      imageIds,
      imageCount,
    );

    return {
      projectId: project._id.toString(),
      imageCount,
    };
  }

  /** Define a capa com imagem do projeto ou remove quando imageId é null. */
  async setCover(
    id: string,
    dto: SetProjectCoverDto,
    user: AuthUser,
  ): Promise<ProjectResponse> {
    if (dto.imageId === null) {
      return this.clearCover(id, user);
    }

    const project = await this.findProjectForWrite(id, user);
    const imageId = new Types.ObjectId(dto.imageId);
    const image = await this.imageModel
      .findOne({
        _id: imageId,
        projectId: project._id,
        deleted: false,
      })
      .select('_id url processedUrl')
      .exec();

    if (!image) {
      const exists = await this.imageModel.exists({
        _id: imageId,
        deleted: false,
      });
      if (exists) {
        throw new BadRequestException('A imagem não pertence a este projeto.');
      }
      throw new NotFoundException('Imagem não encontrada.');
    }

    project.coverImageId = image._id;
    await project.save();

    return this.toResponse(project, image.processedUrl ?? image.url);
  }

  /** Remove a capa atual sem excluir a imagem do projeto. */
  async clearCover(id: string, user: AuthUser): Promise<ProjectResponse> {
    const project = await this.findProjectForWrite(id, user);
    project.coverImageId = null;
    await project.save();
    return this.toResponse(project, null);
  }

  /** Persiste a ordem de todas as imagens ativas do projeto. */
  async reorderImages(
    id: string,
    dto: ReorderProjectImagesDto,
    user: AuthUser,
  ): Promise<void> {
    const project = await this.findProjectForWrite(id, user);
    const images = await this.imageModel
      .find({ projectId: project._id, deleted: false })
      .select('_id')
      .exec();
    const existingIds = new Set(images.map((image) => image._id.toString()));
    const requestedIds = new Set(dto.imageIds);

    if (
      existingIds.size !== dto.imageIds.length ||
      dto.imageIds.some((imageId) => !existingIds.has(imageId)) ||
      requestedIds.size !== dto.imageIds.length
    ) {
      throw new BadRequestException(
        'A ordem deve incluir todas as imagens ativas do projeto.',
      );
    }

    await this.imageModel.bulkWrite(
      dto.imageIds.map((imageId, position) => ({
        updateOne: {
          filter: {
            _id: new Types.ObjectId(imageId),
            projectId: project._id,
            deleted: false,
          },
          update: { $set: { position } },
        },
      })),
    );
  }

  /**
   * Cancela os jobs, desassocia as imagens e faz o soft delete do projeto.
   * Repetir a operação para um projeto já removido continua retornando sucesso.
   */
  async remove(
    id: string,
    dto: DeleteProjectDto,
    user: AuthUser,
  ): Promise<void> {
    const project = await this.findProjectForDelete(id, user);

    if (project.deleted) {
      return;
    }

    await this.requireDeleteConfirmation(project, dto);

    await this.batchModel.updateMany(
      {
        projectId: project._id,
        status: { $in: [BatchStatus.QUEUED, BatchStatus.PROCESSING] },
      },
      { $set: { status: BatchStatus.CANCELLED } },
    );

    await this.imageModel.updateMany(
      { projectId: project._id },
      { $set: { projectId: null, batchId: null, folderId: null } },
    );

    const update = await this.projectModel.updateOne(
      { _id: project._id, deleted: false },
      {
        $set: {
          deleted: true,
          deletedAt: new Date(),
          coverImageId: null,
        },
      },
    );

    if (update.modifiedCount === 0) {
      return;
    }

    await this.publishProjectDeleted(
      project._id.toString(),
      project.ownerId.toString(),
      project.name,
    );
  }

  // O evento sai DEPOIS de salvar e nunca derruba a criação: falha vira warn.
  private async publishProjectCreated(
    projectId: string,
    ownerId: string,
    name: string,
  ): Promise<void> {
    try {
      await this.events?.publish(PROJECTS_TOPIC, {
        type: PROJECT_CREATED,
        projectId,
        ownerId,
        name,
      });
    } catch (err) {
      this.logger.warn(
        `Falha ao publicar ${PROJECT_CREATED}: projectId=${projectId}, motivo=${(err as Error).message}`,
      );
    }
  }

  private async publishProjectUpdated(
    projectId: string,
    ownerId: string,
    name: string,
    description: string | null,
  ): Promise<void> {
    try {
      await this.events?.publish(PROJECTS_TOPIC, {
        type: PROJECT_UPDATED,
        projectId,
        ownerId,
        name,
        description,
      });
    } catch (err) {
      this.logger.warn(
        `Falha ao publicar ${PROJECT_UPDATED}: projectId=${projectId}, motivo=${(err as Error).message}`,
      );
    }
  }

  private async publishProjectImagesAdded(
    projectId: string,
    ownerId: string,
    imageIds: string[],
    imageCount: number,
  ): Promise<void> {
    try {
      await this.events?.publish(PROJECTS_TOPIC, {
        type: PROJECT_IMAGES_ADDED,
        projectId,
        ownerId,
        imageIds,
        imageCount,
      });
    } catch (err) {
      this.logger.warn(
        `Falha ao publicar ${PROJECT_IMAGES_ADDED}: projectId=${projectId}, motivo=${(err as Error).message}`,
      );
    }
  }

  private async publishProjectDeleted(
    projectId: string,
    ownerId: string,
    name: string,
  ): Promise<void> {
    try {
      await this.events?.publish(PROJECTS_TOPIC, {
        type: PROJECT_DELETED,
        projectId,
        ownerId,
        name,
      });
    } catch (err) {
      this.logger.warn(
        `Falha ao publicar ${PROJECT_DELETED}: projectId=${projectId}, motivo=${(err as Error).message}`,
      );
    }
  }

  private async requireDeleteConfirmation(
    project: ProjectDocument,
    dto: DeleteProjectDto,
  ): Promise<void> {
    const imageCount = await this.imageModel.countDocuments({
      projectId: project._id,
      deleted: false,
    });

    if (imageCount === 0) {
      return;
    }

    const confirmation = (dto?.confirmation ?? dto?.name ?? '').trim();
    if (confirmation !== project.name) {
      throw new BadRequestException(
        'Digite o nome do projeto para confirmar a exclusão.',
      );
    }
  }

  private async findProjectForDelete(
    id: string,
    user: AuthUser,
  ): Promise<ProjectDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    const project = await this.projectModel.findById(id);
    if (!project) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    const isOwner = project.ownerId.toString() === user.id;
    if (!isOwner && !user.roles.includes(Role.ADMIN)) {
      throw new ForbiddenException(
        'Você não tem permissão para excluir este projeto.',
      );
    }

    return project;
  }

  private async findProjectForWrite(
    id: string,
    user: AuthUser,
  ): Promise<ProjectDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    const project = await this.projectModel.findOne({
      _id: id,
      deleted: false,
    });

    if (!project) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    const isOwner = project.ownerId.toString() === user.id;
    if (!isOwner && !user.roles.includes(Role.ADMIN)) {
      throw new ForbiddenException(
        'Você não tem permissão para editar este projeto.',
      );
    }

    return project;
  }

  /** Centraliza a validação do ObjectId e o filtro de propriedade usado pelas operações do projeto. */
  async findProjectWithAccess(
    id: string,
    user: AuthUser,
  ): Promise<ProjectDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    const filter: FilterQuery<ProjectDocument> = {
      _id: id,
      deleted: false,
    };

    if (!user.roles.includes(Role.ADMIN)) {
      filter.ownerId = new Types.ObjectId(user.id);
    }

    const project = await this.projectModel.findOne(filter);
    if (!project) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    return project;
  }

  async findProjectForOwner(
    id: string,
    user: AuthUser,
  ): Promise<ProjectDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    const project = await this.projectModel.findOne({
      _id: id,
      deleted: false,
    });
    if (!project) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    if (project.ownerId.toString() !== user.id) {
      throw new ForbiddenException(
        'Apenas o proprietário pode alterar este projeto.',
      );
    }

    return project;
  }

  private async nextProjectImagePosition(
    projectId: Types.ObjectId,
  ): Promise<number> {
    const lastImage = await this.imageModel
      .findOne({ projectId, deleted: false })
      .sort({ position: -1 })
      .select('position')
      .exec();
    return (lastImage?.position ?? -1) + 1;
  }

  private async resolveCoverUrl(
    coverImageId?: Types.ObjectId | null,
  ): Promise<string | null> {
    if (!coverImageId) {
      return null;
    }
    const coverUrls = await this.loadCoverUrls([coverImageId]);
    return coverUrls.get(coverImageId.toString()) ?? null;
  }

  private async loadCoverUrls(
    coverImageIds: Types.ObjectId[],
  ): Promise<Map<string, string>> {
    if (coverImageIds.length === 0) {
      return new Map();
    }

    const images = await this.imageModel
      .find({ _id: { $in: coverImageIds }, deleted: false })
      .select('_id url processedUrl')
      .exec();

    return new Map(
      images.map((image) => [
        image._id.toString(),
        image.processedUrl ?? image.url,
      ]),
    );
  }

  /** Normaliza um documento Mongoose para um objeto de resposta estável, com IDs em texto. */
  private toResponse(
    doc: ProjectDocument,
    coverUrl: string | null,
  ): ProjectResponse {
    const raw = doc.toObject();
    return {
      id: doc._id.toString(),
      name: doc.name,
      description: doc.description ?? null,
      ownerId: doc.ownerId.toString(),
      coverImageId: doc.coverImageId?.toString() ?? null,
      coverUrl,
      status: doc.status,
      createdAt: raw.createdAt as Date,
      updatedAt: raw.updatedAt as Date,
    };
  }
}
