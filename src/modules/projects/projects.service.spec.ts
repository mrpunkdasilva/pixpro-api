import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Query, Types } from 'mongoose';
import { ProjectsService } from './projects.service';
import { Project, ProjectDocument } from './schemas/project.schema';
import { Batch } from '../batches/schemas/batch.schema';
import { BatchStatus } from '../batches/enums/batch.status.enum';
import { Image } from '../images/schemas/image.schema';
import { EventPublisher } from '../events/event-publisher';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';

type MockQueryChain<T> = Partial<Query<T[], T>> & {
  sort: jest.Mock;
  skip: jest.Mock;
  limit: jest.Mock;
  exec: jest.Mock;
};

type MockProjectModel = jest.Mock & {
  find: jest.Mock;
  findOne: jest.Mock;
  findById: jest.Mock;
  findOneAndUpdate: jest.Mock;
  updateOne: jest.Mock;
  countDocuments: jest.Mock;
};

describe('ProjectsService', () => {
  let service: ProjectsService;
  let mockProjectModel: MockProjectModel;
  let mockBatchModel: { updateMany: jest.Mock };
  let mockImageModel: {
    countDocuments: jest.Mock;
    updateMany: jest.Mock;
    bulkWrite: jest.Mock;
    exists: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
  };
  let mockSave: jest.Mock;
  let mockEventPublisher: { publish: jest.Mock };

  const normalUser: AuthUser = {
    id: new Types.ObjectId().toString(),
    email: 'user@test.com',
    roles: [Role.USER],
    tokenVersion: 0,
  };

  const adminUser: AuthUser = {
    id: new Types.ObjectId().toString(),
    email: 'admin@test.com',
    roles: [Role.ADMIN],
    tokenVersion: 0,
  };

  beforeEach(async () => {
    mockSave = jest.fn();
    mockProjectModel = jest.fn((doc: Record<string, unknown>) => ({
      ...doc,
      save: mockSave,
    })) as unknown as MockProjectModel;
    mockProjectModel.find = jest.fn();
    mockProjectModel.findOne = jest.fn();
    mockProjectModel.findById = jest.fn();
    mockProjectModel.findOneAndUpdate = jest.fn();
    mockProjectModel.updateOne = jest
      .fn()
      .mockResolvedValue({ modifiedCount: 1 });
    mockProjectModel.countDocuments = jest.fn();
    mockBatchModel = { updateMany: jest.fn().mockResolvedValue({}) };
    mockImageModel = {
      countDocuments: jest.fn().mockResolvedValue(0),
      updateMany: jest.fn().mockResolvedValue({}),
      bulkWrite: jest.fn().mockResolvedValue({}),
      exists: jest.fn(),
      find: jest.fn(),
      findOne: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      }),
    };

    mockEventPublisher = { publish: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProjectsService,
        {
          provide: getModelToken(Project.name),
          useValue: mockProjectModel,
        },
        {
          provide: getModelToken(Batch.name),
          useValue: mockBatchModel,
        },
        {
          provide: getModelToken(Image.name),
          useValue: mockImageModel,
        },
        {
          provide: EventPublisher,
          useValue: mockEventPublisher,
        },
      ],
    }).compile();

    service = module.get<ProjectsService>(ProjectsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('create', () => {
    it('deve usar o owner do token e publicar project.created após salvar', async () => {
      const projectId = new Types.ObjectId();
      const createdAt = new Date('2026-01-01T10:00:00.000Z');
      const updatedAt = new Date('2026-01-01T10:00:00.000Z');
      mockSave.mockResolvedValue({
        _id: projectId,
        name: 'Projeto novo',
        description: null,
        ownerId: new Types.ObjectId(normalUser.id),
        coverImageId: null,
        status: 'ACTIVE',
        toObject: () => ({ createdAt, updatedAt }),
      });

      const result = await service.create({ name: 'Projeto novo' }, normalUser);

      expect(mockProjectModel).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Projeto novo',
          ownerId: new Types.ObjectId(normalUser.id),
          deleted: false,
        }),
      );
      expect(result).toMatchObject({
        id: projectId.toString(),
        name: 'Projeto novo',
        ownerId: normalUser.id,
        coverImageId: null,
        createdAt,
        updatedAt,
      });
      expect(mockEventPublisher.publish).toHaveBeenCalledWith('projects', {
        type: 'project.created',
        projectId: projectId.toString(),
        ownerId: normalUser.id,
        name: 'Projeto novo',
      });
    });

    it('deve manter a criação quando a publicação do evento falhar', async () => {
      const projectId = new Types.ObjectId();
      mockSave.mockResolvedValue({
        _id: projectId,
        name: 'Projeto novo',
        description: null,
        ownerId: new Types.ObjectId(normalUser.id),
        coverImageId: null,
        status: 'ACTIVE',
        toObject: () => ({
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      });
      mockEventPublisher.publish.mockRejectedValue(new Error('fila fora'));
      const warn = jest.spyOn(Logger.prototype, 'warn');

      const result = await service.create({ name: 'Projeto novo' }, normalUser);

      expect(result.id).toBe(projectId.toString());
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Falha ao publicar project.created'),
      );
    });
  });

  describe('findAll', () => {
    it('deve filtrar estritamente pelo ownerId quando for USER comum', async () => {
      const chainMock: MockQueryChain<ProjectDocument> = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };

      mockProjectModel.countDocuments.mockResolvedValue(0);
      mockProjectModel.find.mockReturnValue(chainMock);

      await service.findAll({}, normalUser);

      expect(mockProjectModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted: false,
          ownerId: new Types.ObjectId(normalUser.id),
        }),
      );
    });

    it('deve listar projetos sem restringir ownerId quando for ADMIN', async () => {
      const chainMock: MockQueryChain<ProjectDocument> = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };

      mockProjectModel.countDocuments.mockResolvedValue(0);
      mockProjectModel.find.mockReturnValue(chainMock);

      await service.findAll({}, adminUser);

      expect(mockProjectModel.find).toHaveBeenCalledWith(
        expect.not.objectContaining({
          ownerId: expect.anything(),
        }),
      );
    });
  });

  describe('findOne', () => {
    it('deve lançar NotFoundException (404) quando o projeto não for encontrado ou pertencer a outro usuário', async () => {
      const targetId = new Types.ObjectId().toString();
      mockProjectModel.findOne.mockResolvedValue(null);

      await expect(service.findOne(targetId, normalUser)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockProjectModel.findOne).toHaveBeenCalledWith({
        _id: targetId,
        deleted: false,
        ownerId: new Types.ObjectId(normalUser.id),
      });
    });

    it('deve retornar o projeto se o usuário autenticado for o dono', async () => {
      const projectId = new Types.ObjectId();
      const ownerObjectId = new Types.ObjectId(normalUser.id);
      const mockDoc = {
        _id: projectId,
        name: 'Projeto 1',
        description: 'Desc',
        ownerId: ownerObjectId,
        status: 'ACTIVE',
        deleted: false,
        toObject: () => ({
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      } as unknown as ProjectDocument;

      mockProjectModel.findOne.mockResolvedValue(mockDoc);

      const result = await service.findOne(projectId.toString(), normalUser);

      expect(result.id).toBe(projectId.toString());
      expect(result.name).toBe('Projeto 1');
      expect(result.coverImageId).toBeNull();
    });
  });

  describe('update', () => {
    const projectId = new Types.ObjectId();
    const createdAt = new Date('2026-01-01T10:00:00.000Z');
    const updatedAt = new Date('2026-02-01T10:00:00.000Z');
    const ownerId = new Types.ObjectId(normalUser.id);

    const existingProject = {
      _id: projectId,
      ownerId,
    } as unknown as ProjectDocument;

    const updatedProject = {
      _id: projectId,
      name: 'Projeto Atualizado',
      description: 'Nova descrição',
      ownerId,
      coverImageId: null,
      status: 'ACTIVE',
      toObject: () => ({ createdAt, updatedAt }),
    } as unknown as ProjectDocument;

    it('deve atualizar atomicamente, publicar project.updated e retornar a representação', async () => {
      mockProjectModel.findOne.mockResolvedValue(existingProject);
      mockProjectModel.findOneAndUpdate.mockResolvedValue(updatedProject);

      const result = await service.update(
        projectId.toString(),
        { name: 'Projeto Atualizado', description: 'Nova descrição' },
        normalUser,
      );

      expect(mockProjectModel.findOne).toHaveBeenCalledWith({
        _id: projectId.toString(),
        deleted: false,
      });
      expect(mockProjectModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: projectId.toString(), deleted: false },
        {
          $set: {
            name: 'Projeto Atualizado',
            description: 'Nova descrição',
          },
        },
        { new: true, runValidators: true },
      );
      expect(result).toMatchObject({
        id: projectId.toString(),
        name: 'Projeto Atualizado',
        description: 'Nova descrição',
        ownerId: normalUser.id,
        updatedAt,
      });
      expect(mockEventPublisher.publish).toHaveBeenCalledWith('projects', {
        type: 'project.updated',
        projectId: projectId.toString(),
        ownerId: normalUser.id,
        name: 'Projeto Atualizado',
        description: 'Nova descrição',
      });
    });

    it('deve retornar 403 e não atualizar quando o projeto pertence a outro usuário', async () => {
      mockProjectModel.findOne.mockResolvedValue({
        _id: projectId,
        ownerId: new Types.ObjectId(),
      } as unknown as ProjectDocument);

      await expect(
        service.update(projectId.toString(), { name: 'Invasão' }, normalUser),
      ).rejects.toThrow(ForbiddenException);
      expect(mockProjectModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(mockEventPublisher.publish).not.toHaveBeenCalled();
    });

    it('deve retornar 404 para projeto inexistente ou ID inválido', async () => {
      mockProjectModel.findOne.mockResolvedValue(null);

      await expect(
        service.update(
          projectId.toString(),
          { name: 'Inexistente' },
          normalUser,
        ),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.update('id-invalido', { name: 'Inexistente' }, normalUser),
      ).rejects.toThrow(NotFoundException);
      expect(mockProjectModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('deve permitir que ADMIN atualize projeto de outro usuário', async () => {
      const otherOwnerId = new Types.ObjectId();
      mockProjectModel.findOne.mockResolvedValue({
        _id: projectId,
        ownerId: otherOwnerId,
      } as unknown as ProjectDocument);
      mockProjectModel.findOneAndUpdate.mockResolvedValue({
        ...updatedProject,
        ownerId: otherOwnerId,
      });

      await service.update(
        projectId.toString(),
        { description: 'Ajuste administrativo' },
        adminUser,
      );

      expect(mockProjectModel.findOneAndUpdate).toHaveBeenCalled();
      expect(mockEventPublisher.publish).toHaveBeenCalledWith(
        'projects',
        expect.objectContaining({ ownerId: otherOwnerId.toString() }),
      );
    });

    it('deve manter a atualização quando a publicação do evento falhar', async () => {
      mockProjectModel.findOne.mockResolvedValue(existingProject);
      mockProjectModel.findOneAndUpdate.mockResolvedValue(updatedProject);
      mockEventPublisher.publish.mockRejectedValue(new Error('fila fora'));
      const warn = jest.spyOn(Logger.prototype, 'warn');

      const result = await service.update(
        projectId.toString(),
        { name: 'Projeto Atualizado' },
        normalUser,
      );

      expect(result.name).toBe('Projeto Atualizado');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Falha ao publicar project.updated'),
      );
    });
  });

  describe('addImages', () => {
    const projectId = new Types.ObjectId();
    const ownerId = new Types.ObjectId(normalUser.id);
    const project = {
      _id: projectId,
      name: 'Projeto',
      ownerId,
      deleted: false,
    } as unknown as ProjectDocument;

    const image = (
      id: Types.ObjectId,
      imageOwnerId = ownerId,
      project?: Types.ObjectId,
    ) => ({
      _id: id,
      ownerId: imageOwnerId,
      projectId: project,
    });

    const mockFoundImages = (images: ReturnType<typeof image>[]) => {
      const query = {
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(images),
      };
      mockImageModel.find.mockReturnValue(query);
      return query;
    };

    it('adiciona imagens próprias, retorna a contagem e publica project.images_added', async () => {
      const first = new Types.ObjectId();
      const second = new Types.ObjectId();
      mockProjectModel.findOne.mockResolvedValue(project);
      const query = mockFoundImages([image(first), image(second)]);
      mockImageModel.countDocuments
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(3);

      const result = await service.addImages(
        projectId.toString(),
        { imageIds: [first.toString(), second.toString()] },
        normalUser,
      );

      expect(mockProjectModel.findOne).toHaveBeenCalledWith({
        _id: projectId.toString(),
        deleted: false,
      });
      expect(query.select).toHaveBeenCalledWith('_id ownerId projectId');
      expect(mockImageModel.find).toHaveBeenCalledWith({
        _id: { $in: [first, second] },
        deleted: false,
      });
      expect(mockImageModel.updateMany).toHaveBeenCalledWith(
        {
          _id: { $in: [first, second] },
          ownerId: new Types.ObjectId(normalUser.id),
          deleted: false,
        },
        { $set: { projectId } },
      );
      expect(mockImageModel.bulkWrite).toHaveBeenCalledWith([
        {
          updateOne: {
            filter: { _id: first, projectId, deleted: false },
            update: { $set: { position: 0 } },
          },
        },
        {
          updateOne: {
            filter: { _id: second, projectId, deleted: false },
            update: { $set: { position: 1 } },
          },
        },
      ]);
      expect(result).toEqual({
        projectId: projectId.toString(),
        imageCount: 3,
      });
      expect(mockEventPublisher.publish).toHaveBeenCalledWith('projects', {
        type: 'project.images_added',
        projectId: projectId.toString(),
        ownerId: normalUser.id,
        imageIds: [first.toString(), second.toString()],
        imageCount: 3,
      });
    });

    it('rejeita imagem já presente no projeto e informa o id duplicado', async () => {
      const duplicate = new Types.ObjectId();
      mockProjectModel.findOne.mockResolvedValue(project);
      mockFoundImages([image(duplicate, ownerId, projectId)]);

      const error = await service
        .addImages(
          projectId.toString(),
          { imageIds: [duplicate.toString()] },
          normalUser,
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        message: expect.stringContaining(duplicate.toString()),
      });
      expect(mockImageModel.updateMany).not.toHaveBeenCalled();
      expect(mockEventPublisher.publish).not.toHaveBeenCalled();
    });

    it('rejeita imagem de outro usuário com ForbiddenException', async () => {
      const foreignImage = new Types.ObjectId();
      mockProjectModel.findOne.mockResolvedValue(project);
      mockFoundImages([image(foreignImage, new Types.ObjectId(), undefined)]);

      await expect(
        service.addImages(
          projectId.toString(),
          { imageIds: [foreignImage.toString()] },
          normalUser,
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(mockImageModel.countDocuments).not.toHaveBeenCalled();
      expect(mockImageModel.updateMany).not.toHaveBeenCalled();
      expect(mockEventPublisher.publish).not.toHaveBeenCalled();
    });

    it('rejeita quando o total ultrapassa 200 imagens', async () => {
      const first = new Types.ObjectId();
      const second = new Types.ObjectId();
      mockProjectModel.findOne.mockResolvedValue(project);
      mockFoundImages([image(first), image(second)]);
      mockImageModel.countDocuments.mockResolvedValueOnce(199);

      await expect(
        service.addImages(
          projectId.toString(),
          { imageIds: [first.toString(), second.toString()] },
          normalUser,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(mockImageModel.updateMany).not.toHaveBeenCalled();
      expect(mockEventPublisher.publish).not.toHaveBeenCalled();
    });

    it('rejeita imagens inexistentes com NotFoundException', async () => {
      const missing = new Types.ObjectId();
      mockProjectModel.findOne.mockResolvedValue(project);
      mockFoundImages([]);

      await expect(
        service.addImages(
          projectId.toString(),
          { imageIds: [missing.toString()] },
          normalUser,
        ),
      ).rejects.toThrow(NotFoundException);

      expect(mockImageModel.updateMany).not.toHaveBeenCalled();
    });

    it('retorna 403 sem consultar imagens quando o projeto é de outro usuário', async () => {
      mockProjectModel.findOne.mockResolvedValue({
        ...project,
        ownerId: new Types.ObjectId(),
      });

      await expect(
        service.addImages(
          projectId.toString(),
          { imageIds: [new Types.ObjectId().toString()] },
          normalUser,
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(mockImageModel.find).not.toHaveBeenCalled();
      expect(mockImageModel.updateMany).not.toHaveBeenCalled();
    });

    it('mantém as imagens adicionadas quando a publicação do evento falha', async () => {
      const imageId = new Types.ObjectId();
      mockProjectModel.findOne.mockResolvedValue(project);
      mockFoundImages([image(imageId)]);
      mockImageModel.countDocuments
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(1);
      mockEventPublisher.publish.mockRejectedValue(new Error('fila fora'));
      const warn = jest.spyOn(Logger.prototype, 'warn');

      const result = await service.addImages(
        projectId.toString(),
        { imageIds: [imageId.toString()] },
        normalUser,
      );

      expect(result.imageCount).toBe(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Falha ao publicar project.images_added'),
      );
    });
  });

  describe('setCover', () => {
    const projectId = new Types.ObjectId();
    const ownerId = new Types.ObjectId(normalUser.id);
    const createdAt = new Date('2026-01-01T10:00:00.000Z');
    const updatedAt = new Date('2026-02-01T10:00:00.000Z');

    const projectDocument = (coverImageId: Types.ObjectId | null = null) =>
      ({
        _id: projectId,
        name: 'Projeto',
        description: null,
        ownerId,
        coverImageId,
        status: 'ACTIVE',
        save: jest.fn().mockResolvedValue(undefined),
        toObject: () => ({ createdAt, updatedAt }),
      }) as unknown as ProjectDocument;

    it('define uma imagem do mesmo projeto e retorna a URL da capa', async () => {
      const imageId = new Types.ObjectId();
      const project = projectDocument();
      mockProjectModel.findOne.mockResolvedValue(project);
      mockImageModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue({
          _id: imageId,
          url: 'https://cdn.test/original.jpg',
          processedUrl: 'https://cdn.test/processed.jpg',
        }),
      });

      const result = await service.setCover(
        projectId.toString(),
        { imageId: imageId.toString() },
        normalUser,
      );

      expect(mockImageModel.findOne).toHaveBeenCalledWith({
        _id: imageId,
        projectId,
        deleted: false,
      });
      expect(project.coverImageId).toBe(imageId);
      expect(project.save).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        id: projectId.toString(),
        coverImageId: imageId.toString(),
        coverUrl: 'https://cdn.test/processed.jpg',
      });
    });

    it('remove a capa quando imageId é null', async () => {
      const project = projectDocument(new Types.ObjectId());
      mockProjectModel.findOne.mockResolvedValue(project);

      const result = await service.setCover(
        projectId.toString(),
        { imageId: null },
        normalUser,
      );

      expect(mockImageModel.findOne).not.toHaveBeenCalled();
      expect(project.coverImageId).toBeNull();
      expect(project.save).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        id: projectId.toString(),
        coverImageId: null,
        coverUrl: null,
      });
    });

    it('permite que ADMIN defina a capa de outro proprietário', async () => {
      const imageId = new Types.ObjectId();
      const project = projectDocument();
      project.ownerId = new Types.ObjectId();
      mockProjectModel.findOne.mockResolvedValue(project);
      mockImageModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue({
          _id: imageId,
          url: 'https://cdn.test/original.jpg',
          processedUrl: null,
        }),
      });

      const result = await service.setCover(
        projectId.toString(),
        { imageId: imageId.toString() },
        adminUser,
      );

      expect(result.coverImageId).toBe(imageId.toString());
      expect(result.coverUrl).toBe('https://cdn.test/original.jpg');
    });

    it('rejeita imagem existente que não pertence ao projeto', async () => {
      mockProjectModel.findOne.mockResolvedValue(projectDocument());
      mockImageModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      });
      mockImageModel.exists.mockResolvedValue({ _id: new Types.ObjectId() });

      await expect(
        service.setCover(
          projectId.toString(),
          { imageId: new Types.ObjectId().toString() },
          normalUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('retorna 404 para imagem inexistente', async () => {
      mockProjectModel.findOne.mockResolvedValue(projectDocument());
      mockImageModel.findOne.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      });
      mockImageModel.exists.mockResolvedValue(null);

      await expect(
        service.setCover(
          projectId.toString(),
          { imageId: new Types.ObjectId().toString() },
          normalUser,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('retorna 403 sem consultar imagem quando o projeto é de outro usuário', async () => {
      mockProjectModel.findOne.mockResolvedValue({
        ...projectDocument(),
        ownerId: new Types.ObjectId(),
      });

      await expect(
        service.setCover(
          projectId.toString(),
          { imageId: new Types.ObjectId().toString() },
          normalUser,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(mockImageModel.findOne).not.toHaveBeenCalled();
    });
  });

  describe('clearCover', () => {
    it('remove a capa sem excluir as imagens', async () => {
      const projectId = new Types.ObjectId();
      const project = {
        _id: projectId,
        name: 'Projeto',
        description: null,
        ownerId: new Types.ObjectId(normalUser.id),
        coverImageId: new Types.ObjectId(),
        status: 'ACTIVE',
        save: jest.fn().mockResolvedValue(undefined),
        toObject: () => ({
          createdAt: new Date('2026-01-01T10:00:00.000Z'),
          updatedAt: new Date('2026-02-01T10:00:00.000Z'),
        }),
      } as unknown as ProjectDocument;
      mockProjectModel.findOne.mockResolvedValue(project);

      const result = await service.clearCover(projectId.toString(), normalUser);

      expect(project.coverImageId).toBeNull();
      expect(project.save).toHaveBeenCalledTimes(1);
      expect(result.coverImageId).toBeNull();
      expect(result.coverUrl).toBeNull();
    });
  });

  describe('reorderImages', () => {
    const projectId = new Types.ObjectId();
    const ownerId = new Types.ObjectId(normalUser.id);
    const first = new Types.ObjectId();
    const second = new Types.ObjectId();
    const project = {
      _id: projectId,
      name: 'Projeto',
      description: null,
      ownerId,
      coverImageId: null,
      status: 'ACTIVE',
      save: jest.fn(),
      toObject: () => ({
        createdAt: new Date('2026-01-01T10:00:00.000Z'),
        updatedAt: new Date('2026-02-01T10:00:00.000Z'),
      }),
    } as unknown as ProjectDocument;

    const mockProjectImages = (ids: Types.ObjectId[]) => {
      mockProjectModel.findOne.mockResolvedValue(project);
      mockImageModel.find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(ids.map((_id) => ({ _id }))),
      });
    };

    it('persiste todas as posições na ordem recebida', async () => {
      mockProjectImages([first, second]);

      await service.reorderImages(
        projectId.toString(),
        { imageIds: [second.toString(), first.toString()] },
        normalUser,
      );

      expect(mockImageModel.find).toHaveBeenCalledWith({
        projectId,
        deleted: false,
      });
      expect(mockImageModel.bulkWrite).toHaveBeenCalledWith([
        {
          updateOne: {
            filter: { _id: second, projectId, deleted: false },
            update: { $set: { position: 0 } },
          },
        },
        {
          updateOne: {
            filter: { _id: first, projectId, deleted: false },
            update: { $set: { position: 1 } },
          },
        },
      ]);
    });

    it('exige exatamente todas as imagens ativas do projeto', async () => {
      mockProjectImages([first, second]);

      await expect(
        service.reorderImages(
          projectId.toString(),
          { imageIds: [first.toString()] },
          normalUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockImageModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('rejeita id duplicado na ordem das imagens', async () => {
      mockProjectImages([first, second]);

      await expect(
        service.reorderImages(
          projectId.toString(),
          { imageIds: [first.toString(), first.toString()] },
          normalUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockImageModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('rejeita id de imagem de outro projeto na ordem', async () => {
      const foreignId = new Types.ObjectId();
      mockProjectImages([first]);

      await expect(
        service.reorderImages(
          projectId.toString(),
          { imageIds: [foreignId.toString()] },
          normalUser,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(mockImageModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('persiste as posições quando a ordem contém 200 imagens', async () => {
      const images = Array.from({ length: 200 }, () => new Types.ObjectId());
      mockProjectImages(images);
      const orderedIds = images.map((image) => image.toString()).reverse();

      await service.reorderImages(
        projectId.toString(),
        { imageIds: orderedIds },
        normalUser,
      );

      const operations = mockImageModel.bulkWrite.mock.calls[0][0];
      expect(operations).toHaveLength(200);
      expect(operations[0]).toEqual({
        updateOne: {
          filter: {
            _id: new Types.ObjectId(orderedIds[0]),
            projectId,
            deleted: false,
          },
          update: { $set: { position: 0 } },
        },
      });
      expect(operations[199].updateOne.update).toEqual({
        $set: { position: 199 },
      });
    });

    it('retorna 403 sem consultar imagens quando o projeto é de outro usuário', async () => {
      mockProjectModel.findOne.mockResolvedValue({
        ...project,
        ownerId: new Types.ObjectId(),
      });

      await expect(
        service.reorderImages(
          projectId.toString(),
          { imageIds: [first.toString()] },
          normalUser,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(mockImageModel.find).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    const projectId = new Types.ObjectId();
    const ownerId = new Types.ObjectId(normalUser.id);
    const project = {
      _id: projectId,
      name: 'Projeto com imagens',
      ownerId,
      deleted: false,
    } as unknown as ProjectDocument;

    it('deve cancelar jobs, desassociar imagens e publicar project.deleted após confirmar', async () => {
      mockProjectModel.findById.mockResolvedValue(project);
      mockImageModel.countDocuments.mockResolvedValue(2);

      await service.remove(
        projectId.toString(),
        { confirmation: 'Projeto com imagens' },
        normalUser,
      );

      expect(mockBatchModel.updateMany).toHaveBeenCalledWith(
        {
          projectId,
          status: { $in: [BatchStatus.QUEUED, BatchStatus.PROCESSING] },
        },
        { $set: { status: BatchStatus.CANCELLED } },
      );
      expect(mockImageModel.updateMany).toHaveBeenCalledWith(
        { projectId },
        { $set: { projectId: null, batchId: null, folderId: null } },
      );
      expect(mockProjectModel.updateOne).toHaveBeenCalledWith(
        { _id: projectId, deleted: false },
        {
          $set: {
            deleted: true,
            deletedAt: expect.any(Date),
            coverImageId: null,
          },
        },
      );

      const cancelOrder = mockBatchModel.updateMany.mock.invocationCallOrder[0];
      const detachOrder = mockImageModel.updateMany.mock.invocationCallOrder[0];
      const deleteOrder =
        mockProjectModel.updateOne.mock.invocationCallOrder[0];
      expect(cancelOrder).toBeLessThan(detachOrder);
      expect(detachOrder).toBeLessThan(deleteOrder);

      expect(mockEventPublisher.publish).toHaveBeenCalledWith('projects', {
        type: 'project.deleted',
        projectId: projectId.toString(),
        ownerId: normalUser.id,
        name: 'Projeto com imagens',
      });
    });

    it('deve aceitar o nome no campo name como confirmação', async () => {
      mockProjectModel.findById.mockResolvedValue(project);
      mockImageModel.countDocuments.mockResolvedValue(1);

      await service.remove(
        projectId.toString(),
        { name: 'Projeto com imagens' },
        normalUser,
      );

      expect(mockProjectModel.updateOne).toHaveBeenCalled();
    });

    it('deve permitir excluir projeto sem imagens sem confirmação', async () => {
      mockProjectModel.findById.mockResolvedValue(project);
      mockImageModel.countDocuments.mockResolvedValue(0);

      await service.remove(projectId.toString(), {}, normalUser);

      expect(mockProjectModel.updateOne).toHaveBeenCalled();
      expect(mockEventPublisher.publish).toHaveBeenCalledWith(
        'projects',
        expect.objectContaining({ type: 'project.deleted' }),
      );
    });

    it.each([
      ['ausente', {}],
      ['divergente', { confirmation: 'Outro nome' }],
    ])(
      'deve rejeitar confirmação %s para projeto com imagens',
      async (_label, dto) => {
        mockProjectModel.findById.mockResolvedValue(project);
        mockImageModel.countDocuments.mockResolvedValue(1);

        await expect(
          service.remove(projectId.toString(), dto, normalUser),
        ).rejects.toThrow(BadRequestException);

        expect(mockBatchModel.updateMany).not.toHaveBeenCalled();
        expect(mockImageModel.updateMany).not.toHaveBeenCalled();
        expect(mockProjectModel.updateOne).not.toHaveBeenCalled();
        expect(mockEventPublisher.publish).not.toHaveBeenCalled();
      },
    );

    it('deve retornar 403 e não alterar nada quando outro usuário tentar excluir', async () => {
      mockProjectModel.findById.mockResolvedValue({
        ...project,
        ownerId: new Types.ObjectId(),
      } as unknown as ProjectDocument);

      const otherUser = {
        ...normalUser,
        id: new Types.ObjectId().toString(),
      };
      await expect(
        service.remove(
          projectId.toString(),
          { confirmation: 'Projeto com imagens' },
          otherUser,
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(mockImageModel.countDocuments).not.toHaveBeenCalled();
      expect(mockBatchModel.updateMany).not.toHaveBeenCalled();
      expect(mockImageModel.updateMany).not.toHaveBeenCalled();
      expect(mockProjectModel.updateOne).not.toHaveBeenCalled();
      expect(mockEventPublisher.publish).not.toHaveBeenCalled();
    });

    it('deve permitir que ADMIN exclua projeto de outro usuário', async () => {
      mockProjectModel.findById.mockResolvedValue({
        ...project,
        ownerId: new Types.ObjectId(),
        deleted: false,
      } as unknown as ProjectDocument);
      mockImageModel.countDocuments.mockResolvedValue(0);

      await service.remove(
        projectId.toString(),
        { confirmation: 'Projeto com imagens' },
        adminUser,
      );

      expect(mockProjectModel.updateOne).toHaveBeenCalled();
      expect(mockEventPublisher.publish).toHaveBeenCalled();
    });

    it('deve ser idempotente para projeto já removido', async () => {
      mockProjectModel.findById.mockResolvedValue({
        ...project,
        deleted: true,
      } as unknown as ProjectDocument);
      mockImageModel.countDocuments.mockResolvedValue(2);

      await service.remove(projectId.toString(), {}, normalUser);

      expect(mockBatchModel.updateMany).not.toHaveBeenCalled();
      expect(mockImageModel.updateMany).not.toHaveBeenCalled();
      expect(mockProjectModel.updateOne).not.toHaveBeenCalled();
      expect(mockEventPublisher.publish).not.toHaveBeenCalled();
    });

    it('não deve publicar novamente quando outra requisição já removeu o projeto', async () => {
      mockProjectModel.findById.mockResolvedValue(project);
      mockImageModel.countDocuments.mockResolvedValue(0);
      mockProjectModel.updateOne.mockResolvedValue({ modifiedCount: 0 });

      await service.remove(projectId.toString(), {}, normalUser);

      expect(mockEventPublisher.publish).not.toHaveBeenCalled();
    });

    it('deve retornar 404 para projeto inexistente ou ID inválido', async () => {
      mockProjectModel.findById.mockResolvedValue(null);

      await expect(
        service.remove(projectId.toString(), {}, normalUser),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.remove('id-invalido', {}, normalUser),
      ).rejects.toThrow(NotFoundException);
      expect(mockProjectModel.findById).toHaveBeenCalledTimes(1);
    });

    it('deve manter a exclusão quando a publicação do evento falhar', async () => {
      mockProjectModel.findById.mockResolvedValue(project);
      mockImageModel.countDocuments.mockResolvedValue(0);
      mockEventPublisher.publish.mockRejectedValue(new Error('fila fora'));
      const warn = jest.spyOn(Logger.prototype, 'warn');

      await service.remove(projectId.toString(), {}, normalUser);

      expect(mockProjectModel.updateOne).toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Falha ao publicar project.deleted'),
      );
    });
  });
});
