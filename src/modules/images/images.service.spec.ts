import { ConflictException, NotFoundException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { QueryImageDto } from './dto/query.image.dto';
import { SearchImageDto } from './dto/search.image.dto';
import { ImageAiStatus } from './enums/image-ai-status.enum';
import { ImageStatus } from './enums/image.status.enum';
import { GALLERY_IMAGE_FIELDS, ImagesService } from './images.service';
import { ImageFailureCode } from './enums/image-failure-code.enum';
import { Image, ImageSchema } from './schemas/image.schema';
import { Project } from '../projects/schemas/project.schema';
import { STORAGE_PROVIDER } from '../storage/storage.tokens';
import { StorageObjectNotFoundError } from '../storage/errors/storage.errors';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { Batch } from '../batches/schemas/batch.schema';
import { EventPublisher } from '../events/event-publisher';
import { AiModelCatalogueService } from '../processing/ai/ai-model-catalogue.service';
import { ProjectAiConfigService } from '../projects/ai-config/project-ai-config.service';

describe('ImagesService', () => {
  it.each([
    // Listagem mais recentes primeiro e filtro por data de upload.
    [{ ownerId: 1, deleted: 1, createdAt: -1, _id: -1 }],
    // Busca por prefixo normalizado e ordenação por nome.
    [{ ownerId: 1, deleted: 1, searchName: 1, _id: 1 }],
    [{ ownerId: 1, deleted: 1, sizeBytes: 1, _id: 1 }],
    [{ ownerId: 1, deleted: 1, status: 1, createdAt: -1, _id: -1 }],
    [{ ownerId: 1, deleted: 1, aiStatus: 1, createdAt: -1, _id: -1 }],
  ])('defines the owner-scoped gallery index %j', (fields) => {
    expect(ImageSchema.indexes()).toContainEqual([
      fields,
      { background: true },
    ]);
  });

  let service: ImagesService;
  let mockImageModel: Record<string, jest.Mock>;
  let mockProjectModel: Record<string, jest.Mock>;
  let mockStorage: { delete: jest.Mock };
  let mockBatchModel: Record<string, jest.Mock>;
  let mockEvents: { publish: jest.Mock };
  let mockCatalogue: {
    forOperation: jest.Mock;
    require: jest.Mock;
    validateParameters: jest.Mock;
  };
  let mockAiConfig: { resolveForProject: jest.Mock };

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
    mockImageModel = {
      findOne: jest.fn(),
      exists: jest.fn(),
      updateOne: jest.fn(),
      deleteOne: jest.fn(),
      find: jest.fn(),
      countDocuments: jest.fn(),
      findOneAndUpdate: jest.fn(),
    };
    mockProjectModel = { find: jest.fn(), exists: jest.fn() };
    mockStorage = { delete: jest.fn() };
    mockBatchModel = {
      create: jest.fn().mockResolvedValue({ deleteOne: jest.fn() }),
    };
    mockEvents = { publish: jest.fn().mockResolvedValue(undefined) };
    mockCatalogue = {
      forOperation: jest.fn().mockReturnValue({ id: 'mdl_upscale' }),
      require: jest.fn((id: string) => ({ id })),
      validateParameters: jest.fn((_id, parameters = {}) => parameters),
    };
    mockAiConfig = {
      resolveForProject: jest.fn().mockResolvedValue({
        modelId: 'mdl_upscale',
        operation: 'upscale',
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ImagesService,
        {
          provide: getModelToken(Image.name),
          useValue: mockImageModel,
        },
        {
          provide: getModelToken(Project.name),
          useValue: mockProjectModel,
        },
        { provide: STORAGE_PROVIDER, useValue: mockStorage },
        { provide: getModelToken(Batch.name), useValue: mockBatchModel },
        { provide: EventPublisher, useValue: mockEvents },
        { provide: AiModelCatalogueService, useValue: mockCatalogue },
        { provide: ProjectAiConfigService, useValue: mockAiConfig },
      ],
    }).compile();

    service = module.get<ImagesService>(ImagesService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('findAllImages', () => {
    it('filtra por usuário, status, projeto e nome, aplicando paginação', async () => {
      const projectId = new Types.ObjectId().toString();
      const docs = [{ _id: 'image-1' }];
      const query = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(docs),
      };
      mockImageModel.countDocuments.mockResolvedValue(11);
      mockImageModel.find.mockReturnValue(query);

      const result = await service.findAllImages(
        {
          page: 3,
          limit: 5,
          status: ImageStatus.DONE,
          projectId,
          search: 'cat',
        } as QueryImageDto,
        normalUser,
      );

      const expectedFilter = {
        deleted: false,
        ownerId: new Types.ObjectId(normalUser.id),
        status: ImageStatus.DONE,
        projectId: new Types.ObjectId(projectId),
        searchName: { $regex: /^cat/ },
      };
      expect(mockImageModel.countDocuments).toHaveBeenCalledWith(
        expectedFilter,
      );
      expect(mockImageModel.find).toHaveBeenCalledWith(expectedFilter);
      expect(query.sort).toHaveBeenCalledWith({
        position: 1,
        createdAt: 1,
        _id: 1,
      });
      expect(query.skip).toHaveBeenCalledWith(10);
      expect(query.limit).toHaveBeenCalledWith(5);
      expect(query.select).toHaveBeenCalledWith(GALLERY_IMAGE_FIELDS);
      expect(result).toEqual({
        items: docs,
        page: 3,
        limit: 5,
        total: 11,
        filters: { status: ImageStatus.DONE, projectId, search: 'cat' },
        sort: { by: 'position', order: 'asc' },
      });
    });

    it('restringe ADMIN ao próprio usuário e retorna página vazia para limite máximo', async () => {
      const query = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      mockImageModel.countDocuments.mockResolvedValue(0);
      mockImageModel.find.mockReturnValue(query);

      const result = await service.findAllImages(
        { page: 2, limit: 500, projectId: 'invalid-project' } as QueryImageDto,
        adminUser,
      );

      expect(mockImageModel.find).toHaveBeenCalledWith({
        deleted: false,
        ownerId: new Types.ObjectId(adminUser.id),
      });
      expect(query.skip).toHaveBeenCalledWith(100);
      expect(query.limit).toHaveBeenCalledWith(100);
      expect(query.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
      expect(result).toEqual({
        items: [],
        page: 2,
        limit: 100,
        total: 0,
        filters: {},
        sort: { by: 'createdAt', order: 'desc' },
      });
    });
  });

  describe('findAllImages: filtros e ordenação (US-049)', () => {
    const owner = () => new Types.ObjectId(normalUser.id);
    let query: Record<string, jest.Mock>;

    beforeEach(() => {
      query = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      mockImageModel.countDocuments.mockResolvedValue(0);
      mockImageModel.find.mockReturnValue(query);
    });

    const list = (dto: Partial<QueryImageDto>) =>
      service.findAllImages(dto as QueryImageDto, normalUser);

    it('combina status, etapa de IA e intervalo de upload com AND', async () => {
      const result = await list({
        status: ImageStatus.DONE,
        aiStatus: ImageAiStatus.DONE,
        uploadedFrom: '2026-11-01T00:00:00.000Z',
        uploadedTo: '2026-11-15T12:30:00.000Z',
      });

      expect(mockImageModel.find).toHaveBeenCalledWith({
        deleted: false,
        ownerId: owner(),
        status: ImageStatus.DONE,
        aiStatus: ImageAiStatus.DONE,
        createdAt: {
          $gte: new Date('2026-11-01T00:00:00.000Z'),
          $lte: new Date('2026-11-15T12:30:00.000Z'),
        },
      });
      expect(result.filters).toEqual({
        status: ImageStatus.DONE,
        aiStatus: ImageAiStatus.DONE,
        uploadedFrom: '2026-11-01T00:00:00.000Z',
        uploadedTo: '2026-11-15T12:30:00.000Z',
      });
    });

    it('filtra pelo efeito aplicado e devolve o filtro ativo', async () => {
      const result = await list({ effect: 'enhance' });

      expect(mockImageModel.find).toHaveBeenCalledWith(
        expect.objectContaining({ effect: 'enhance' }),
      );
      expect(result.filters).toEqual({ effect: 'enhance' });
    });

    it('busca por prefixo normalizado e escapado sem regex bruta', async () => {
      await list({ search: '  Ação+  ' });

      expect(mockImageModel.find).toHaveBeenCalledWith(
        expect.objectContaining({ searchName: { $regex: /^acao\+/ } }),
      );
    });

    it('trata uploadedTo sem hora como o dia inteiro (UTC)', async () => {
      await list({ uploadedTo: '2026-11-15' });

      expect(mockImageModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          createdAt: { $lt: new Date('2026-11-16T00:00:00.000Z') },
        }),
      );
    });

    it('considera imagens sem aiStatus como NOT_REQUESTED', async () => {
      await list({ aiStatus: ImageAiStatus.NOT_REQUESTED });

      expect(mockImageModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          aiStatus: { $in: [ImageAiStatus.NOT_REQUESTED, null] },
        }),
      );
    });

    it.each([
      ['name', 'asc', { searchName: 1, _id: 1 }],
      ['name', 'desc', { searchName: -1, _id: -1 }],
      ['createdAt', 'asc', { createdAt: 1, _id: 1 }],
      ['createdAt', 'desc', { createdAt: -1, _id: -1 }],
      ['size', 'asc', { sizeBytes: 1, _id: 1 }],
      ['size', 'desc', { sizeBytes: -1, _id: -1 }],
    ] as const)(
      'ordena por %s %s no campo indexado, com desempate por _id',
      async (sortBy, order, expected) => {
        const result = await list({ sortBy, order });

        expect(query.sort).toHaveBeenCalledWith(expected);
        expect(result.sort).toEqual({ by: sortBy, order });
      },
    );

    it('usa ordem decrescente quando só sortBy é informado', async () => {
      const result = await list({ sortBy: 'size' });

      expect(query.sort).toHaveBeenCalledWith({ sizeBytes: -1, _id: -1 });
      expect(result.sort).toEqual({ by: 'size', order: 'desc' });
    });

    it('respeita order sem sortBy aplicando-o à data de upload', async () => {
      await list({ order: 'asc' });

      expect(query.sort).toHaveBeenCalledWith({ createdAt: 1, _id: 1 });
    });

    it('permite ordenar um projeto explicitamente em vez da ordem manual', async () => {
      const projectId = new Types.ObjectId().toString();
      const result = await list({ projectId, sortBy: 'name', order: 'asc' });

      expect(query.sort).toHaveBeenCalledWith({ searchName: 1, _id: 1 });
      expect(result.filters).toEqual({ projectId });
    });

    it('não devolve como ativos filtros vazios ou projectId inválido', async () => {
      const result = await list({ projectId: 'invalido', search: '' });

      expect(result.filters).toEqual({});
    });
  });

  describe('searchImages', () => {
    const buildQuery = (docs: unknown[]) => ({
      hint: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(docs),
    });

    it('busca por prefixo normalizado, escapa metacaracteres e restringe ao dono', async () => {
      const docs = [{ _id: 'image-1' }];
      const query = buildQuery(docs);
      mockImageModel.countDocuments.mockResolvedValue(4);
      mockImageModel.find.mockReturnValue(query);

      const result = await service.searchImages(
        { q: '  Ação+  ', page: 2, limit: 5 } as SearchImageDto,
        normalUser,
      );

      const expectedFilter = {
        deleted: false,
        ownerId: new Types.ObjectId(normalUser.id),
        searchName: { $regex: /^acao\+/ },
      };
      expect(mockImageModel.countDocuments).toHaveBeenCalledWith(
        expectedFilter,
      );
      expect(mockImageModel.find).toHaveBeenCalledWith(expectedFilter);
      expect(query.hint).toHaveBeenCalledWith({
        ownerId: 1,
        deleted: 1,
        searchName: 1,
        _id: 1,
      });
      expect(query.sort).toHaveBeenCalledWith({ searchName: 1, _id: 1 });
      expect(query.skip).toHaveBeenCalledWith(5);
      expect(query.limit).toHaveBeenCalledWith(5);
      expect(query.select).toHaveBeenCalledWith(GALLERY_IMAGE_FIELDS);
      expect(result).toEqual({
        items: docs,
        page: 2,
        limit: 5,
        total: 4,
        filters: { search: 'Ação+' },
        sort: { by: 'name', order: 'asc' },
      });
    });

    it('combina o termo buscado com status, etapa de IA e intervalo', async () => {
      const query = buildQuery([]);
      mockImageModel.countDocuments.mockResolvedValue(0);
      mockImageModel.find.mockReturnValue(query);

      const result = await service.searchImages(
        {
          q: '  Ação+  ',
          status: ImageStatus.DONE,
          aiStatus: ImageAiStatus.DONE,
          uploadedFrom: '2026-11-01',
          uploadedTo: '2026-11-10',
          sortBy: 'size',
          order: 'asc',
        } as SearchImageDto,
        normalUser,
      );

      expect(mockImageModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: new Types.ObjectId(normalUser.id),
          status: ImageStatus.DONE,
          aiStatus: ImageAiStatus.DONE,
          createdAt: {
            $gte: new Date('2026-11-01'),
            $lt: new Date('2026-11-11T00:00:00.000Z'),
          },
          searchName: { $regex: /^acao\+/ },
        }),
      );
      expect(query.sort).toHaveBeenCalledWith({ sizeBytes: 1, _id: 1 });
      expect(query.hint).not.toHaveBeenCalled();
      expect(result.sort).toEqual({ by: 'size', order: 'asc' });
      expect(result.filters).toEqual({
        status: ImageStatus.DONE,
        aiStatus: ImageAiStatus.DONE,
        uploadedFrom: '2026-11-01',
        uploadedTo: '2026-11-10',
        search: 'Ação+',
      });
    });

    it('usa paginação padrão e limita o tamanho da página', async () => {
      const query = buildQuery([]);
      mockImageModel.countDocuments.mockResolvedValue(0);
      mockImageModel.find.mockReturnValue(query);

      const result = await service.searchImages(
        { q: 'foto', page: 1, limit: 500 } as SearchImageDto,
        adminUser,
      );

      expect(mockImageModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: new Types.ObjectId(adminUser.id),
          searchName: { $regex: /^foto/ },
        }),
      );
      expect(query.skip).toHaveBeenCalledWith(0);
      expect(query.limit).toHaveBeenCalledWith(100);
      expect(result).toEqual({
        items: [],
        page: 1,
        limit: 100,
        total: 0,
        filters: { search: 'foto' },
        sort: { by: 'name', order: 'asc' },
      });
    });
  });

  describe('findBatchImages', () => {
    it('filtra o lote e o dono, com os valores padrão de paginação', async () => {
      const batchId = new Types.ObjectId().toString();
      const query = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      mockImageModel.countDocuments.mockResolvedValue(0);
      mockImageModel.find.mockReturnValue(query);

      const result = await service.findBatchImages(
        batchId,
        {} as QueryImageDto,
        normalUser,
      );

      expect(mockImageModel.countDocuments).toHaveBeenCalledWith({
        batchId: new Types.ObjectId(batchId),
        deleted: false,
        ownerId: new Types.ObjectId(normalUser.id),
      });
      expect(query.skip).toHaveBeenCalledWith(0);
      expect(query.limit).toHaveBeenCalledWith(10);
      expect(result.currentPage).toBe(1);
    });

    it('permite que ADMIN filtre o status do lote sem restringir proprietário', async () => {
      const batchId = new Types.ObjectId().toString();
      const query = {
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      mockImageModel.countDocuments.mockResolvedValue(2);
      mockImageModel.find.mockReturnValue(query);

      await service.findBatchImages(
        batchId,
        { page: 2, limit: 1, status: ImageStatus.FAILED } as QueryImageDto,
        adminUser,
      );

      expect(mockImageModel.find).toHaveBeenCalledWith({
        batchId: new Types.ObjectId(batchId),
        deleted: false,
        status: ImageStatus.FAILED,
      });
      expect(query.skip).toHaveBeenCalledWith(1);
      expect(query.limit).toHaveBeenCalledWith(1);
    });
  });

  describe('findOneImage', () => {
    it('deve retornar a imagem se o ID for válido e pertencer ao usuário', async () => {
      const imageId = new Types.ObjectId().toString();
      const metadata = {
        _id: imageId,
        ownerId: normalUser.id,
        storageKey: 'original.jpg',
      };
      const mockImage = { ...metadata, toObject: () => metadata };

      mockImageModel.findOne.mockResolvedValue(mockImage);

      const result = await service.findOneImage(imageId, normalUser);

      expect(mockImageModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: imageId,
          deleted: false,
        }),
      );
      expect(result).toMatchObject({
        ...metadata,
        originalKey: metadata.storageKey,
      });
    });

    it('deve permitir que ADMIN busque imagens de qualquer usuário (sem filtro ownerId)', async () => {
      const imageId = new Types.ObjectId().toString();
      mockImageModel.findOne.mockResolvedValue({
        _id: imageId,
        toObject: () => ({ _id: imageId }),
      });

      await service.findOneImage(imageId, adminUser);

      expect(mockImageModel.findOne).toHaveBeenCalledWith(
        expect.not.objectContaining({ ownerId: expect.anything() }),
      );
    });

    it('deve lançar NotFoundException se o ID for inválido', async () => {
      await expect(
        service.findOneImage('invalid-id', normalUser),
      ).rejects.toThrow(NotFoundException);
    });

    it('deve lançar NotFoundException se a imagem não existir', async () => {
      const imageId = new Types.ObjectId().toString();
      mockImageModel.findOne.mockResolvedValue(null);

      await expect(service.findOneImage(imageId, normalUser)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('removeImage', () => {
    it('remove os arquivos original e processado, atualiza a capa e exclui o registro', async () => {
      const imageId = new Types.ObjectId().toString();
      const projectId = new Types.ObjectId();
      const remainingImageId = new Types.ObjectId();
      const image = {
        _id: new Types.ObjectId(imageId),
        storageKey: 'originals/image.png',
        processedKey: 'processed/image.webp',
      };
      const project = {
        _id: projectId,
        coverImageId: image._id,
        save: jest.fn().mockResolvedValue(undefined),
      };
      const remainingQuery = {
        sort: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue({ _id: remainingImageId }),
      };
      mockImageModel.findOne.mockResolvedValueOnce(image);
      mockImageModel.findOne.mockReturnValueOnce(remainingQuery);
      mockProjectModel.find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([project]),
      });

      await service.removeImage(imageId, normalUser);

      expect(mockStorage.delete).toHaveBeenNthCalledWith(1, image.storageKey);
      expect(mockStorage.delete).toHaveBeenNthCalledWith(2, image.processedKey);
      expect(mockProjectModel.find).toHaveBeenCalledWith({
        coverImageId: image._id,
        deleted: false,
      });
      expect(mockImageModel.findOne).toHaveBeenLastCalledWith({
        projectId,
        _id: { $ne: image._id },
        deleted: false,
      });
      expect(remainingQuery.sort).toHaveBeenCalledWith({
        position: 1,
        createdAt: 1,
        _id: 1,
      });
      expect(project.coverImageId).toBe(remainingImageId);
      expect(project.save).toHaveBeenCalledTimes(1);
      expect(mockImageModel.deleteOne).toHaveBeenCalledWith({
        _id: image._id,
      });
    });

    it('returns successfully on a repeated deletion', async () => {
      const imageId = new Types.ObjectId().toString();
      const image = {
        _id: new Types.ObjectId(imageId),
        storageKey: 'originals/image.png',
      };
      mockImageModel.findOne
        .mockResolvedValueOnce(image)
        .mockResolvedValueOnce(null);
      mockImageModel.exists.mockResolvedValue(null);
      mockProjectModel.find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.removeImage(imageId, normalUser);
      await expect(
        service.removeImage(imageId, normalUser),
      ).resolves.toBeUndefined();

      expect(mockStorage.delete).toHaveBeenCalledTimes(1);
      expect(mockImageModel.deleteOne).toHaveBeenCalledTimes(1);
    });

    it('allows ADMIN to delete an image without an owner filter', async () => {
      const imageId = new Types.ObjectId().toString();
      const image = {
        _id: new Types.ObjectId(imageId),
        storageKey: 'originals/another-users-image.png',
      };
      mockImageModel.findOne.mockResolvedValue(image);
      mockProjectModel.find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await service.removeImage(imageId, adminUser);

      expect(mockImageModel.findOne).toHaveBeenCalledWith({
        _id: imageId,
        deleted: false,
      });
      expect(mockStorage.delete).toHaveBeenCalledWith(image.storageKey);
      expect(mockImageModel.deleteOne).toHaveBeenCalledWith({
        _id: image._id,
      });
    });

    it('does not delete an image owned by another user', async () => {
      mockImageModel.findOne.mockResolvedValue(null);
      mockImageModel.exists.mockResolvedValue({ _id: new Types.ObjectId() });

      await expect(
        service.removeImage(new Types.ObjectId().toString(), normalUser),
      ).rejects.toThrow(NotFoundException);
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });

    it('continues cleanup when a stored object is already missing', async () => {
      const imageId = new Types.ObjectId().toString();
      const image = {
        _id: new Types.ObjectId(imageId),
        storageKey: 'originals/missing.png',
      };
      mockImageModel.findOne.mockResolvedValue(image);
      mockStorage.delete.mockRejectedValue(
        new StorageObjectNotFoundError(image.storageKey),
      );
      mockProjectModel.find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      });

      await expect(
        service.removeImage(imageId, normalUser),
      ).resolves.toBeUndefined();
      expect(mockImageModel.deleteOne).toHaveBeenCalledWith({
        _id: image._id,
      });
    });

    it('propagates storage failures without deleting the database record', async () => {
      const imageId = new Types.ObjectId().toString();
      const image = {
        _id: new Types.ObjectId(imageId),
        storageKey: 'originals/image.png',
      };
      const storageError = new Error('Storage unavailable');
      mockImageModel.findOne.mockResolvedValue(image);
      mockStorage.delete.mockRejectedValue(storageError);

      await expect(service.removeImage(imageId, normalUser)).rejects.toBe(
        storageError,
      );
      expect(mockImageModel.deleteOne).not.toHaveBeenCalled();
    });
  });

  describe('updateImage', () => {
    it('atualiza somente os campos válidos enviados', async () => {
      const imageId = new Types.ObjectId().toString();
      const projectId = new Types.ObjectId().toString();
      const image = {
        originalName: 'old.png',
        status: ImageStatus.UPLOADED,
        projectId: undefined as Types.ObjectId | undefined,
        save: jest.fn().mockResolvedValue(undefined),
      };
      mockImageModel.findOne.mockResolvedValue(image);

      mockProjectModel.exists.mockResolvedValue({ _id: projectId });
      const result = await service.updateImage(
        imageId,
        {
          originalName: '  new.png  ',
          status: ImageStatus.DONE,
          projectId,
        },
        normalUser,
      );

      expect(result).toBe(image);
      expect(image.originalName).toBe('new.png');
      expect(image.status).toBe(ImageStatus.DONE);
      expect(image.projectId).toEqual(new Types.ObjectId(projectId));
      expect(image.save).toHaveBeenCalledTimes(1);
    });

    it('mantém os campos quando os valores enviados são vazios ou o projeto é inválido', async () => {
      const imageId = new Types.ObjectId().toString();
      const image = {
        originalName: 'keep.png',
        status: ImageStatus.UPLOADED,
        projectId: undefined as Types.ObjectId | undefined,
        save: jest.fn().mockResolvedValue(undefined),
      };
      mockImageModel.findOne.mockResolvedValue(image);

      await service.updateImage(
        imageId,
        { originalName: '', projectId: 'invalid-project' },
        normalUser,
      );

      expect(image.originalName).toBe('keep.png');
      expect(image.status).toBe(ImageStatus.UPLOADED);
      expect(image.projectId).toBeUndefined();
      expect(image.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('reprocessImage', () => {
    it('marca a imagem como PROCESSING e salva antes de retorná-la', async () => {
      const imageId = new Types.ObjectId().toString();
      const image = {
        status: ImageStatus.FAILED,
        save: jest.fn().mockResolvedValue(undefined),
      };
      mockImageModel.findOne.mockResolvedValue(image);

      const result = await service.reprocessImage(
        imageId,
        'grayscale',
        normalUser,
      );

      expect(result).toBe(image);
      expect(image.status).toBe(ImageStatus.PROCESSING);
      expect(image.save).toHaveBeenCalledTimes(1);
    });

    it('resolve upscale sem considerar parâmetros salvos para outro modelo', async () => {
      const projectId = new Types.ObjectId();
      const image = {
        _id: new Types.ObjectId(),
        projectId,
        ownerId: new Types.ObjectId(normalUser.id),
        status: ImageStatus.DONE,
        updatedAt: new Date(),
      };
      mockImageModel.findOne.mockResolvedValue(image);
      mockImageModel.findOneAndUpdate.mockResolvedValue(image);

      await service.reprocessImage(image._id.toString(), 'upscale', normalUser);

      expect(mockAiConfig.resolveForProject).toHaveBeenCalledWith(
        String(projectId),
        { operation: 'upscale', ignoreProjectParameters: true },
      );
      expect(mockCatalogue.require).toHaveBeenCalledWith('mdl_upscale');
    });

    it('limpa os dados da falha anterior ao reprocessar', async () => {
      const image = {
        status: ImageStatus.FAILED,
        failureCode: ImageFailureCode.PROCESSING_FAILED as
          ImageFailureCode | undefined,
        failureReason: 'boom' as string | undefined,
        failedAt: new Date() as Date | undefined,
        save: jest.fn().mockResolvedValue(undefined),
      };
      mockImageModel.findOne.mockResolvedValue(image);

      await service.reprocessImage(
        new Types.ObjectId().toString(),
        'blur',
        normalUser,
      );

      expect(image.failureCode).toBeUndefined();
      expect(image.failureReason).toBeUndefined();
      expect(image.failedAt).toBeUndefined();
    });

    it.each([
      [
        {
          status: ImageStatus.EXPIRED,
          failureCode: ImageFailureCode.ABANDONED,
        },
      ],
      [
        {
          status: ImageStatus.FAILED,
          failureCode: ImageFailureCode.UPLOAD_MISSING,
          storageConfirmedAt: null,
        },
      ],
    ])(
      'recusa com 409 quando o original não existe mais (%j)',
      async (state) => {
        const image = { ...state, save: jest.fn() };
        mockImageModel.findOne.mockResolvedValue(image);

        await expect(
          service.reprocessImage(
            new Types.ObjectId().toString(),
            'blur',
            normalUser,
          ),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(image.save).not.toHaveBeenCalled();
      },
    );
  });

  describe('removeImage e webhooks de storage', () => {
    it('marca deletionRequestedAt antes de apagar os objetos e desfaz se o storage falhar', async () => {
      const image = {
        _id: new Types.ObjectId(),
        storageKey: 'originals/image.png',
      };
      mockImageModel.findOne.mockResolvedValue(image);
      mockStorage.delete.mockRejectedValue(new Error('Storage unavailable'));

      await expect(
        service.removeImage(image._id.toString(), normalUser),
      ).rejects.toThrow('Storage unavailable');

      expect(mockImageModel.updateOne).toHaveBeenNthCalledWith(
        1,
        { _id: image._id },
        { $set: { deletionRequestedAt: expect.any(Date) } },
      );
      expect(mockImageModel.updateOne).toHaveBeenNthCalledWith(
        2,
        { _id: image._id },
        { $set: { deletionRequestedAt: null } },
      );
    });
  });
});
