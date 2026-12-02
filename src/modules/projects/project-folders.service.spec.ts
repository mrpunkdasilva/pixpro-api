import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { Image } from '../images/schemas/image.schema';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { ProjectFoldersService } from './project-folders.service';
import { Project } from './schemas/project.schema';
import { ProjectFolder } from './schemas/project-folder.schema';

describe('ProjectFoldersService', () => {
  let service: ProjectFoldersService;
  let mockProjectModel: { findOne: jest.Mock };
  let mockFolderModel: jest.Mock & {
    exists: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
  };
  let mockImageModel: { findOne: jest.Mock; updateMany: jest.Mock };
  let mockFolderSave: jest.Mock;

  const ownerId = new Types.ObjectId();
  const projectId = new Types.ObjectId().toString();
  const folderId = new Types.ObjectId();
  const owner: AuthUser = {
    id: ownerId.toString(),
    email: 'owner@test.com',
    roles: [Role.USER],
    tokenVersion: 0,
  };

  const folderDocument = (
    id = folderId,
    name = 'Favoritas',
  ): Record<string, unknown> => ({
    _id: id,
    projectId: new Types.ObjectId(projectId),
    name,
    createdAt: new Date('2026-01-01T10:00:00.000Z'),
    updatedAt: new Date('2026-01-01T10:00:00.000Z'),
    toObject: () => ({
      createdAt: new Date('2026-01-01T10:00:00.000Z'),
      updatedAt: new Date('2026-01-01T10:00:00.000Z'),
    }),
  });

  beforeEach(async () => {
    mockFolderSave = jest.fn();
    mockProjectModel = {
      findOne: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(projectId),
        ownerId,
        deleted: false,
      }),
    };
    mockFolderModel = jest.fn((doc: Record<string, unknown>) => ({
      ...doc,
      save: mockFolderSave,
    })) as unknown as typeof mockFolderModel;
    mockFolderModel.exists = jest.fn().mockResolvedValue(null);
    mockFolderModel.find = jest.fn();
    mockFolderModel.findOne = jest.fn();
    mockFolderModel.findOneAndUpdate = jest.fn();
    mockImageModel = {
      findOne: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProjectFoldersService,
        {
          provide: getModelToken(Project.name),
          useValue: mockProjectModel,
        },
        {
          provide: getModelToken(ProjectFolder.name),
          useValue: mockFolderModel,
        },
        {
          provide: getModelToken(Image.name),
          useValue: mockImageModel,
        },
      ],
    }).compile();

    service = module.get(ProjectFoldersService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('cria pasta normalizando o nome e a chave única', async () => {
    const saved = folderDocument(folderId, 'Favoritas');
    mockFolderSave.mockResolvedValue(saved);

    const result = await service.create(
      projectId,
      { name: '  Favoritas  ' },
      owner,
    );

    expect(mockProjectModel.findOne).toHaveBeenCalledWith({
      _id: projectId,
      deleted: false,
    });
    expect(mockFolderModel).toHaveBeenCalledWith({
      projectId: new Types.ObjectId(projectId),
      ownerId,
      name: 'Favoritas',
      nameKey: 'favoritas',
    });
    expect(result).toMatchObject({
      id: folderId.toString(),
      projectId,
      name: 'Favoritas',
    });
  });

  it('rejeita nome duplicado antes de salvar', async () => {
    mockFolderModel.exists.mockResolvedValue({ _id: folderId });

    await expect(
      service.create(projectId, { name: 'Favoritas' }, owner),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(mockFolderSave).not.toHaveBeenCalled();
  });

  it('rejeita gerenciamento por quem não é proprietário', async () => {
    const other: AuthUser = { ...owner, id: new Types.ObjectId().toString() };

    await expect(
      service.create(projectId, { name: 'Favoritas' }, other),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('permite que ADMIN gerencie pastas de outro proprietário', async () => {
    const admin: AuthUser = {
      ...owner,
      id: new Types.ObjectId().toString(),
      roles: [Role.ADMIN],
    };
    mockFolderSave.mockResolvedValue(folderDocument(folderId, 'Favoritas'));

    const result = await service.create(
      projectId,
      { name: 'Favoritas' },
      admin,
    );

    expect(result.name).toBe('Favoritas');
  });

  it('renomeia a pasta aplicando a nova chave única', async () => {
    const renamed = folderDocument(folderId, 'Melhores');
    mockFolderModel.findOne.mockResolvedValue(folderDocument());
    mockFolderModel.findOneAndUpdate.mockResolvedValue(renamed);

    const result = await service.rename(
      projectId,
      folderId.toString(),
      { name: '  Melhores ' },
      owner,
    );

    expect(mockFolderModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: folderId.toString(),
        projectId: new Types.ObjectId(projectId),
      },
      { $set: { name: 'Melhores', nameKey: 'melhores' } },
      { new: true, runValidators: true },
    );
    expect(result.name).toBe('Melhores');
  });

  it('retorna 404 ao renomear pasta inexistente com nome já usado', async () => {
    mockFolderModel.findOne.mockResolvedValue(null);
    mockFolderModel.exists.mockResolvedValue({ _id: folderId });

    await expect(
      service.rename(
        projectId,
        folderId.toString(),
        { name: 'Favoritas' },
        owner,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(mockFolderModel.exists).not.toHaveBeenCalled();
  });

  it('remove a pasta e desassocia suas imagens', async () => {
    const deleteOne = jest.fn().mockResolvedValue({});
    mockFolderModel.findOne.mockResolvedValue({ deleteOne });

    await service.remove(projectId, folderId.toString(), owner);

    expect(mockImageModel.updateMany).toHaveBeenCalledWith(
      {
        projectId: new Types.ObjectId(projectId),
        folderId,
      },
      { $set: { folderId: null } },
    );
    expect(deleteOne).toHaveBeenCalled();
  });

  it('move a imagem para a pasta e para a raiz', async () => {
    const imageId = new Types.ObjectId();
    const image = {
      _id: imageId,
      folderId: null,
      save: jest.fn().mockResolvedValue({}),
    };
    mockImageModel.findOne.mockResolvedValue(image);
    mockFolderModel.findOne.mockResolvedValue({
      projectId: new Types.ObjectId(projectId),
    });

    const moved = await service.moveImage(
      projectId,
      imageId.toString(),
      { folderId: folderId.toString() },
      owner,
    );

    expect(image.folderId).toEqual(folderId);
    expect(moved).toEqual({
      imageId: imageId.toString(),
      projectId,
      folderId: folderId.toString(),
    });

    const toRoot = await service.moveImage(
      projectId,
      imageId.toString(),
      { folderId: null },
      owner,
    );

    expect(image.folderId).toBeNull();
    expect(toRoot.folderId).toBeNull();
  });

  it('rejeita mover imagem para pasta de outro projeto', async () => {
    const imageId = new Types.ObjectId();
    const image = {
      _id: imageId,
      folderId: null,
      save: jest.fn().mockResolvedValue({}),
    };
    mockImageModel.findOne.mockResolvedValue(image);
    mockFolderModel.findOne.mockResolvedValue({
      projectId: new Types.ObjectId(),
    });

    await expect(
      service.moveImage(
        projectId,
        imageId.toString(),
        { folderId: new Types.ObjectId().toString() },
        owner,
      ),
    ).rejects.toThrow(
      new BadRequestException('A pasta pertence a outro projeto.'),
    );

    expect(image.save).not.toHaveBeenCalled();
  });

  it('retorna 404 ao mover imagem para pasta inexistente', async () => {
    const imageId = new Types.ObjectId();
    const image = {
      _id: imageId,
      folderId: null,
      save: jest.fn().mockResolvedValue({}),
    };
    mockImageModel.findOne.mockResolvedValue(image);
    mockFolderModel.findOne.mockResolvedValue(null);

    await expect(
      service.moveImage(
        projectId,
        imageId.toString(),
        { folderId: new Types.ObjectId().toString() },
        owner,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(image.save).not.toHaveBeenCalled();
  });

  it('move pela rota canônica para a pasta e para a raiz', async () => {
    const imageId = new Types.ObjectId();
    const image = {
      _id: imageId,
      projectId: new Types.ObjectId(projectId),
      folderId: null,
      save: jest.fn().mockResolvedValue({}),
    };
    mockImageModel.findOne.mockResolvedValue(image);
    mockFolderModel.findOne.mockResolvedValue({
      projectId: new Types.ObjectId(projectId),
    });

    const moved = await service.moveImageByImageId(
      imageId.toString(),
      { folderId: folderId.toString() },
      owner,
    );

    expect(mockImageModel.findOne).toHaveBeenCalledWith({
      _id: imageId.toString(),
      deleted: false,
    });
    expect(image.folderId).toEqual(folderId);
    expect(moved).toEqual({
      imageId: imageId.toString(),
      projectId,
      folderId: folderId.toString(),
    });

    const toRoot = await service.moveImageByImageId(
      imageId.toString(),
      { folderId: null },
      owner,
    );

    expect(image.folderId).toBeNull();
    expect(toRoot.folderId).toBeNull();
  });

  it('rejeita imagem sem projeto na rota canônica', async () => {
    const imageId = new Types.ObjectId();
    const image = {
      _id: imageId,
      projectId: null,
      folderId: null,
      save: jest.fn().mockResolvedValue({}),
    };
    mockImageModel.findOne.mockResolvedValue(image);

    await expect(
      service.moveImageByImageId(imageId.toString(), { folderId: null }, owner),
    ).rejects.toThrow(
      new BadRequestException('A imagem não pertence a um projeto.'),
    );

    expect(image.save).not.toHaveBeenCalled();
  });

  it('aplica proprietário ou ADMIN na rota canônica', async () => {
    const imageId = new Types.ObjectId();
    const image = {
      _id: imageId,
      projectId: new Types.ObjectId(projectId),
      folderId: null,
      save: jest.fn().mockResolvedValue({}),
    };
    mockImageModel.findOne.mockResolvedValue(image);
    const other: AuthUser = { ...owner, id: new Types.ObjectId().toString() };
    const admin: AuthUser = { ...other, roles: [Role.ADMIN] };

    await expect(
      service.moveImageByImageId(imageId.toString(), { folderId: null }, other),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const moved = await service.moveImageByImageId(
      imageId.toString(),
      { folderId: null },
      admin,
    );

    expect(moved.projectId).toBe(projectId);
    expect(image.save).toHaveBeenCalledTimes(1);
  });
});
