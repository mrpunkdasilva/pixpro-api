import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { Image, ImageDocument } from '../images/schemas/image.schema';
import { Project, ProjectDocument } from './schemas/project.schema';
import {
  ProjectFolder,
  ProjectFolderDocument,
} from './schemas/project-folder.schema';
import { CreateFolderDto } from './dto/create-folder.dto';
import { MoveImageFolderDto } from './dto/move-image-folder.dto';

export interface ProjectFolderResponse {
  id: string;
  projectId: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MoveImageFolderResponse {
  imageId: string;
  projectId: string;
  folderId: string | null;
}

@Injectable()
export class ProjectFoldersService {
  constructor(
    @InjectModel(Project.name)
    private readonly projectModel: Model<ProjectDocument>,
    @InjectModel(ProjectFolder.name)
    private readonly folderModel: Model<ProjectFolderDocument>,
    @InjectModel(Image.name)
    private readonly imageModel: Model<ImageDocument>,
  ) {}

  async findAll(
    projectId: string,
    user: AuthUser,
  ): Promise<ProjectFolderResponse[]> {
    await this.findProjectWithAccess(projectId, user);

    const folders = await this.folderModel
      .find({ projectId: new Types.ObjectId(projectId) })
      .sort({ name: 1, _id: 1 })
      .exec();

    return folders.map((folder) => this.toResponse(folder));
  }

  async create(
    projectId: string,
    dto: CreateFolderDto,
    user: AuthUser,
  ): Promise<ProjectFolderResponse> {
    const project = await this.findProjectForWrite(projectId, user);

    const name = dto.name.trim();
    const nameKey = name.toLowerCase();
    await this.ensureNameAvailable(projectId, nameKey);

    try {
      const folder = await new this.folderModel({
        projectId: new Types.ObjectId(projectId),
        ownerId: project.ownerId,
        name,
        nameKey,
      }).save();

      return this.toResponse(folder);
    } catch (error) {
      this.rethrowDuplicateName(error);
      throw error;
    }
  }

  async rename(
    projectId: string,
    folderId: string,
    dto: CreateFolderDto,
    user: AuthUser,
  ): Promise<ProjectFolderResponse> {
    await this.findProjectForWrite(projectId, user);

    const target = await this.folderModel.findOne({
      _id: folderId,
      projectId: new Types.ObjectId(projectId),
    });
    if (!target) {
      throw new NotFoundException('Pasta não encontrada.');
    }

    const name = dto.name.trim();
    const nameKey = name.toLowerCase();
    await this.ensureNameAvailable(projectId, nameKey, folderId);

    try {
      const folder = await this.folderModel.findOneAndUpdate(
        { _id: folderId, projectId: new Types.ObjectId(projectId) },
        { $set: { name, nameKey } },
        { new: true, runValidators: true },
      );

      if (!folder) {
        throw new NotFoundException('Pasta não encontrada.');
      }

      return this.toResponse(folder);
    } catch (error) {
      this.rethrowDuplicateName(error);
      throw error;
    }
  }

  async remove(
    projectId: string,
    folderId: string,
    user: AuthUser,
  ): Promise<void> {
    await this.findProjectForWrite(projectId, user);

    const folder = await this.folderModel.findOne({
      _id: folderId,
      projectId: new Types.ObjectId(projectId),
    });
    if (!folder) {
      throw new NotFoundException('Pasta não encontrada.');
    }

    await this.imageModel.updateMany(
      {
        projectId: new Types.ObjectId(projectId),
        folderId: new Types.ObjectId(folderId),
      },
      { $set: { folderId: null } },
    );
    await folder.deleteOne();
  }

  async moveImage(
    projectId: string,
    imageId: string,
    dto: MoveImageFolderDto,
    user: AuthUser,
  ): Promise<MoveImageFolderResponse> {
    await this.findProjectForWrite(projectId, user);

    if (!Types.ObjectId.isValid(imageId)) {
      throw new NotFoundException('Imagem não encontrada.');
    }

    const image = await this.imageModel.findOne({
      _id: imageId,
      projectId: new Types.ObjectId(projectId),
      deleted: false,
    });
    if (!image) {
      throw new NotFoundException('Imagem não encontrada.');
    }

    return this.moveImageToFolder(image, dto, projectId);
  }

  async moveImageByImageId(
    imageId: string,
    dto: MoveImageFolderDto,
    user: AuthUser,
  ): Promise<MoveImageFolderResponse> {
    if (!Types.ObjectId.isValid(imageId)) {
      throw new NotFoundException('Imagem não encontrada.');
    }

    const image = await this.imageModel.findOne({
      _id: imageId,
      deleted: false,
    });
    if (!image) {
      throw new NotFoundException('Imagem não encontrada.');
    }
    if (!image.projectId) {
      throw new BadRequestException('A imagem não pertence a um projeto.');
    }

    const project = await this.findProjectForWrite(
      image.projectId.toString(),
      user,
    );
    return this.moveImageToFolder(image, dto, project._id.toString());
  }

  private async moveImageToFolder(
    image: ImageDocument,
    dto: MoveImageFolderDto,
    projectId: string,
  ): Promise<MoveImageFolderResponse> {
    const folderId = dto.folderId ?? null;
    await this.ensureFolderInProject(folderId, new Types.ObjectId(projectId));

    image.folderId = folderId ? new Types.ObjectId(folderId) : null;
    await image.save();

    return {
      imageId: image._id.toString(),
      projectId,
      folderId,
    };
  }

  private async ensureFolderInProject(
    folderId: string | null,
    projectId: Types.ObjectId,
  ): Promise<void> {
    if (!folderId) {
      return;
    }

    const folder = await this.folderModel.findOne({ _id: folderId });
    if (!folder) {
      throw new NotFoundException('Pasta não encontrada.');
    }
    if (folder.projectId.toString() !== projectId.toString()) {
      throw new BadRequestException('A pasta pertence a outro projeto.');
    }
  }

  private async ensureNameAvailable(
    projectId: string,
    nameKey: string,
    exceptFolderId?: string,
  ): Promise<void> {
    const filter: FilterQuery<ProjectFolderDocument> = {
      projectId: new Types.ObjectId(projectId),
      nameKey,
    };
    if (exceptFolderId) {
      filter._id = { $ne: new Types.ObjectId(exceptFolderId) };
    }

    const existing = await this.folderModel.exists(filter);
    if (existing) {
      throw new ConflictException(
        'Já existe uma pasta com esse nome neste projeto.',
      );
    }
  }

  private rethrowDuplicateName(error: unknown): void {
    if ((error as { code?: number }).code === 11000) {
      throw new ConflictException(
        'Já existe uma pasta com esse nome neste projeto.',
      );
    }
  }

  private async findProjectWithAccess(
    id: string,
    user: AuthUser,
  ): Promise<ProjectDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Projeto não encontrado.');
    }

    const filter: FilterQuery<ProjectDocument> = { _id: id, deleted: false };
    if (!user.roles.includes(Role.ADMIN)) {
      filter.ownerId = new Types.ObjectId(user.id);
    }

    const project = await this.projectModel.findOne(filter);
    if (!project) {
      throw new NotFoundException('Projeto não encontrado.');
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
        'Apenas o proprietário ou ADMIN pode gerenciar pastas deste projeto.',
      );
    }

    return project;
  }

  private toResponse(folder: ProjectFolderDocument): ProjectFolderResponse {
    const raw = folder.toObject();
    return {
      id: folder._id.toString(),
      projectId: folder.projectId.toString(),
      name: folder.name,
      createdAt: raw.createdAt as Date,
      updatedAt: raw.updatedAt as Date,
    };
  }
}
