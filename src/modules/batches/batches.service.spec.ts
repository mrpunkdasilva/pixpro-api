import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { Job } from '../processing/schemas/job.schema';
import { BatchesService } from './batches.service';
import { Batch } from './schemas/batch.schema';
import { Image } from '../images/schemas/image.schema';
import { STORAGE_PROVIDER } from '../storage/storage.tokens';
import { ProjectsService } from '../projects/projects.service';
import { EventPublisher } from '../events/event-publisher';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { AiModelCatalogueService } from '../processing/ai/ai-model-catalogue.service';
import { ProjectAiConfigService } from '../projects/ai-config/project-ai-config.service';
import { ParameterValidatorService } from '../projects/ai-config/parameter-validator.service';

type MockMongooseModel = jest.Mock & {
  findOne: jest.Mock;
  find: jest.Mock;
  countDocuments: jest.Mock;
};

describe('BatchesService', () => {
  let service: BatchesService;
  let mockBatchModel: MockMongooseModel;
  let mockImageModel: MockMongooseModel;
  let mockStorage: Record<string, jest.Mock>;
  let mockProjectsService: Record<string, jest.Mock>;
  let mockEventPublisher: Record<string, jest.Mock>;
  let mockConfigService: Record<string, jest.Mock>;

  const user: AuthUser = {
    id: new Types.ObjectId().toString(),
    email: 'user@test.com',
    roles: [Role.USER],
    tokenVersion: 0,
  };

  const projectId = new Types.ObjectId().toString();

  beforeEach(async () => {
    // Factory function para simular `new this.model(...)`
    const createMockInstance = (data: unknown) => {
      const instance = {
        ...((data as object) || {}),
        _id: new Types.ObjectId(),
        save: jest.fn().mockImplementation(() => Promise.resolve(instance)),
      };
      return instance;
    };

    mockBatchModel = Object.assign(
      jest.fn().mockImplementation(createMockInstance),
      {
        findOne: jest.fn(),
        find: jest.fn(),
        countDocuments: jest.fn(),
      },
    );

    mockImageModel = Object.assign(
      jest.fn().mockImplementation(createMockInstance),
      {
        findOne: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnThis(),
          select: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue(null),
        }),
        find: jest.fn(),
        countDocuments: jest.fn(),
      },
    );

    mockStorage = {
      upload: jest.fn().mockResolvedValue({}),
      getUrl: jest.fn().mockResolvedValue('http://storage.local/image.jpg'),
    };

    mockProjectsService = {
      findOne: jest.fn().mockResolvedValue({ _id: projectId }),
    };

    mockEventPublisher = {
      publish: jest.fn().mockResolvedValue(undefined),
    };

    mockConfigService = {
      getOrThrow: jest.fn().mockReturnValue('pixpro.images.events'),
    };
    const catalogue = new AiModelCatalogueService(
      new ConfigService({
        AI_MODEL_CATALOGUE: JSON.stringify([
          {
            id: 'mdl_84f2',
            name: 'Fast',
            provider: 'Tester',
            description: 'Low latency',
            endpoint: 'http://localhost:1234/detect',
          },
          {
            id: 'mdl_bg',
            name: 'Background',
            provider: 'Tester',
            description: 'Remove background',
            operation: 'remove-background',
            endpoint: 'http://localhost:1234/remove-background',
          },
          {
            id: 'mdl_up',
            name: 'Upscale',
            provider: 'Tester',
            description: 'Upscale',
            operation: 'upscale',
            endpoint: 'http://localhost:1234/upscale',
          },
        ]),
      }),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BatchesService,
        { provide: getModelToken(Job.name), useValue: { create: jest.fn() } },
        {
          provide: ProjectAiConfigService,
          useValue: {
            getStored: jest
              .fn()
              .mockResolvedValue({ modelId: null, parameters: {} }),
          },
        },
        {
          provide: ParameterValidatorService,
          useValue: new ParameterValidatorService(catalogue),
        },
        { provide: getModelToken(Batch.name), useValue: mockBatchModel },
        { provide: getModelToken(Image.name), useValue: mockImageModel },
        { provide: STORAGE_PROVIDER, useValue: mockStorage },
        { provide: ProjectsService, useValue: mockProjectsService },
        { provide: EventPublisher, useValue: mockEventPublisher },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: AiModelCatalogueService, useValue: catalogue },
      ],
    }).compile();

    service = module.get<BatchesService>(BatchesService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('createBatch', () => {
    it('deve validar o projeto, criar lote, fazer upload das imagens e disparar eventos', async () => {
      const dto = { effects: ['blur'], modelId: 'mdl_84f2' };
      const files = [
        {
          originalname: 'test1.jpg',
          mimetype: 'image/jpeg',
          size: 1024,
          buffer: Buffer.from('test'),
        } as Express.Multer.File,
      ];

      const result = await service.createBatch(projectId, dto, files, user);

      expect(mockProjectsService.findOne).toHaveBeenCalledWith(projectId, user);

      expect(mockStorage.upload).toHaveBeenCalledTimes(1);
      expect(mockStorage.upload).toHaveBeenCalledWith(
        expect.objectContaining({
          mimeType: 'image/jpeg',
          content: files[0].buffer,
        }),
      );

      expect(mockEventPublisher.publish).toHaveBeenCalledTimes(2);
      expect(mockEventPublisher.publish).toHaveBeenLastCalledWith(
        'pixpro.images.events',
        expect.objectContaining({
          type: 'BatchQueued',
          payload: expect.objectContaining({
            projectId,
            total: 1,
            effects: ['blur'],
          }),
        }),
      );

      expect(result).toHaveProperty('batchId');
      expect(mockBatchModel).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: 'mdl_84f2',
          effectiveAiConfig: expect.objectContaining({
            modelId: 'mdl_84f2',
            operation: 'detect-objects',
            parameters: {},
          }),
        }),
      );
    });

    it('mantém o modelo selecionado na primeira posição e alinhado ao effectiveAiConfig', async () => {
      await service.createBatch(
        projectId,
        {
          effects: ['remove-background', 'detect-objects'],
          modelId: 'mdl_bg',
        },
        [],
        user,
      );

      expect(mockBatchModel).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: 'mdl_bg',
          backgroundModelId: 'mdl_bg',
          effectiveAiConfig: expect.objectContaining({ modelId: 'mdl_bg' }),
        }),
      );
    });

    it('não persiste effectiveAiConfig quando não há modelo efetivo', async () => {
      await service.createBatch(projectId, { effects: ['blur'] }, [], user);

      const batchData = mockBatchModel.mock.calls.at(-1)?.[0];
      expect(batchData).not.toHaveProperty('modelId');
      expect(batchData).not.toHaveProperty('effectiveAiConfig');
    });

    it('rejeita ID desconhecido antes de criar lote, enviar arquivos ou publicar eventos', async () => {
      await expect(
        service.createBatch(
          projectId,
          { effects: ['blur'], modelId: 'Tester' },
          [],
          user,
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          message: 'Modelo de IA desconhecido.',
          errors: [{ field: 'modelId', reason: expect.any(String) }],
        },
      });
      expect(mockBatchModel).not.toHaveBeenCalled();
      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockEventPublisher.publish).not.toHaveBeenCalled();
    });

    it('deve falhar se o ProjectsService lançar erro (usuário sem permissão)', async () => {
      mockProjectsService.findOne.mockRejectedValue(new NotFoundException());

      await expect(
        service.createBatch(projectId, { effects: [] }, [], user),
      ).rejects.toThrow(NotFoundException);

      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockEventPublisher.publish).not.toHaveBeenCalled();
    });
  });

  describe('findOneBatch', () => {
    it('deve retornar o lote se o usuário tiver acesso (ownerId correspondente)', async () => {
      const batchId = new Types.ObjectId().toString();
      const mockBatch = { _id: batchId, ownerId: user.id };

      mockBatchModel.findOne.mockResolvedValue(mockBatch);

      const result = await service.findOneBatch(batchId, user);

      expect(mockBatchModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: batchId,
          ownerId: new Types.ObjectId(user.id),
        }),
      );
      expect(result).toEqual(mockBatch);
    });

    it('deve lançar NotFoundException se o lote não existir', async () => {
      const batchId = new Types.ObjectId().toString();
      mockBatchModel.findOne.mockResolvedValue(null);

      await expect(service.findOneBatch(batchId, user)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
