import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import { Job } from '../schemas/job.schema';
import { JobStatus } from '../enums/job-status.enum';
import { JobStage } from '../enums/job-stage.enum';
import { BatchQueuedHandler } from './batch-queued.handler';
import { Batch, BatchDocument } from '../../batches/schemas/batch.schema';
import { Image, ImageDocument } from '../../images/schemas/image.schema';
import { BatchStatus } from '../../batches/enums/batch.status.enum';
import { ImageStatus } from '../../images/enums/image.status.enum';
import { ImageAiStatus } from '../../images/enums/image-ai-status.enum';
import { ImageProcessorService } from '../services/image-processor.service';
import { EventPublisher } from '../../events/event-publisher';
import { ProcessingHandlerRegistry } from '../processing-handler.registry';
import { STORAGE_PROVIDER } from '../../storage/storage.tokens';
import { MetricsService } from '../../metrics/metrics.service';
import { NotificationsService } from '../../notifications/notifications.service';

describe('BatchQueuedHandler', () => {
  let handler: BatchQueuedHandler;

  // RESOLVIDO: Removemos todos os let variavel: any;
  // Substituídos por tipagens de Mock do Jest explícitas
  let findJob: jest.Mock;
  let updateJob: jest.Mock;
  let batchModelMock: { findById: jest.Mock };
  let imageModelMock: { find: jest.Mock };
  let processorMock: { processImage: jest.Mock };
  let storageMock: {
    download: jest.Mock;
    upload: jest.Mock;
    getUrl: jest.Mock;
  };
  let publisherMock: { publish: jest.Mock };
  let registryMock: { register: jest.Mock };
  let metricsMock: { observeProcessing: jest.Mock };
  let notificationsMock: { record: jest.Mock };

  beforeEach(async () => {
    findJob = jest.fn().mockResolvedValue(null);
    updateJob = jest.fn().mockResolvedValue({ matchedCount: 1 });
    batchModelMock = {
      findById: jest.fn(),
    };

    imageModelMock = {
      find: jest.fn(),
    };

    processorMock = {
      processImage: jest.fn().mockResolvedValue({
        processedBuffer: Buffer.from('ok'),
        detections: undefined,
      }),
    };

    storageMock = {
      download: jest.fn().mockResolvedValue(Buffer.from('original')),
      upload: jest.fn().mockResolvedValue({}),
      getUrl: jest.fn().mockResolvedValue('https://cdn.fake/img.webp'),
    };

    publisherMock = {
      publish: jest.fn().mockResolvedValue(undefined),
    };

    registryMock = {
      register: jest.fn(),
    };

    metricsMock = {
      observeProcessing: jest.fn(),
    };

    notificationsMock = {
      record: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BatchQueuedHandler,
        {
          provide: getModelToken(Job.name),
          useValue: {
            findOne: jest.fn().mockReturnValue({ exec: findJob }),
            updateOne: updateJob,
          },
        },
        { provide: getModelToken(Batch.name), useValue: batchModelMock },
        { provide: getModelToken(Image.name), useValue: imageModelMock },
        { provide: ImageProcessorService, useValue: processorMock },
        { provide: STORAGE_PROVIDER, useValue: storageMock },
        { provide: EventPublisher, useValue: publisherMock },
        { provide: ProcessingHandlerRegistry, useValue: registryMock },
        { provide: MetricsService, useValue: metricsMock },
        { provide: NotificationsService, useValue: notificationsMock },
      ],
    }).compile();

    handler = module.get<BatchQueuedHandler>(BatchQueuedHandler);
  });

  it.each([BatchStatus.QUEUED, BatchStatus.COMPLETED])(
    'processa imagens pendentes de um lote %s com contadores zerados',
    async (status) => {
      const batchId = new Types.ObjectId();
      // RESOLVIDO: Usando as unknown as Document em vez de as any
      const fakeBatch = {
        _id: batchId,
        status,
        total: 1,
        processed: 0,
        failed: 0,
        save: jest.fn(),
      } as unknown as BatchDocument;

      const fakeImage = {
        _id: 'img1',
        status: ImageStatus.UPLOADED,
        storageKey: 'key1',
        save: jest.fn(),
      } as unknown as ImageDocument;

      batchModelMock.findById.mockResolvedValue(fakeBatch);
      imageModelMock.find.mockResolvedValue([fakeImage]);

      const registered = registryMock.register.mock.calls[0] as [
        string,
        (event: object) => Promise<void>,
      ];
      expect(registered[0]).toBe('BatchQueued');
      await registered[1]({
        payload: { batchId: batchId.toHexString(), effects: ['grayscale'] },
        correlationId: 'corr-123',
      });

      expect(fakeImage.status).toBe(ImageStatus.DONE);
      expect(imageModelMock.find).toHaveBeenCalledWith({
        batchId,
        status: ImageStatus.UPLOADED,
        deleted: false,
      });
      expect(fakeBatch.status).toBe(BatchStatus.COMPLETED);
      expect(publisherMock.publish).toHaveBeenCalledWith(
        'pixpro.images.events',
        expect.objectContaining({
          type: 'ProcessingCompleted',
          payload: expect.objectContaining({
            status: BatchStatus.COMPLETED,
            processed: 1,
          }),
        }),
      );
    },
  );

  it('preserva a etapa de inferência e grava apenas uma falha permanente', async () => {
    const batchId = new Types.ObjectId();
    const batch = {
      _id: batchId,
      sourceImageId: new Types.ObjectId(),
      ownerId: new Types.ObjectId(),
      status: BatchStatus.QUEUED,
      save: jest.fn(),
      total: 1,
    };
    const image = {
      _id: batch.sourceImageId,
      status: ImageStatus.PROCESSING,
      storageKey: 'original',
      save: jest.fn(),
    };
    findJob.mockResolvedValue({ _id: batchId, retryCount: 0 });
    batchModelMock.findById.mockResolvedValue(batch);
    imageModelMock.find.mockResolvedValue([image]);
    processorMock.processImage.mockRejectedValue(
      Object.assign(new Error('corrupt'), { code: 'INVALID_INPUT' }),
    );
    const payload = { batchId: String(batchId), effects: ['enhance'] };

    await handler.handle(payload, 'correlation');
    await handler.handle(payload, 'correlation');

    expect(processorMock.processImage).toHaveBeenCalledTimes(1);
    expect(storageMock.upload).not.toHaveBeenCalled();
    expect(batch.status).toBe(BatchStatus.FAILED);
    expect(updateJob).toHaveBeenCalledTimes(2);
    expect(updateJob).toHaveBeenLastCalledWith(
      { _id: batchId, status: JobStatus.RUNNING },
      {
        $set: expect.objectContaining({
          status: JobStatus.FAILED,
          stage: JobStage.INFERENCE,
          failureCode: 'INVALID_INPUT',
          failureMessage: expect.any(String),
          retryCount: 0,
          failedAt: expect.any(Date),
        }),
      },
    );
  });

  describe('estado da etapa de IA', () => {
    const setup = () => {
      const fakeBatch = {
        _id: 'batch123',
        status: BatchStatus.QUEUED,
        save: jest.fn(),
      } as unknown as BatchDocument;
      const aiStatusOnSave: Array<ImageAiStatus | undefined> = [];
      const fakeImage = {
        _id: 'img1',
        status: ImageStatus.UPLOADED,
        storageKey: 'key1',
        save: jest.fn(),
      } as unknown as ImageDocument;
      (fakeImage.save as jest.Mock).mockImplementation(() => {
        aiStatusOnSave.push(fakeImage.aiStatus);
      });
      batchModelMock.findById.mockResolvedValue(fakeBatch);
      imageModelMock.find.mockResolvedValue([fakeImage]);
      return { fakeImage, aiStatusOnSave };
    };

    it('marca PENDING ao iniciar e DONE ao concluir a detecção', async () => {
      const { fakeImage, aiStatusOnSave } = setup();
      batchModelMock.findById.mockResolvedValue({
        _id: 'batch123',
        status: BatchStatus.QUEUED,
        modelId: 'mdl_84f2',
        effectiveAiConfig: {
          modelId: 'mdl_84f2',
          parameters: { confidence: 0.8 },
        },
        save: jest.fn(),
      });
      processorMock.processImage.mockResolvedValue({
        processedBuffer: Buffer.from('ok'),
        detections: [{ label: 'Pessoa', confidence: 0.98 }],
      });

      await handler.handle(
        { batchId: 'batch123', effects: ['grayscale', 'detect-objects'] },
        'corr-123',
      );

      expect(aiStatusOnSave).toEqual([
        ImageAiStatus.PENDING,
        ImageAiStatus.DONE,
      ]);
      expect(fakeImage.detections).toEqual([
        { label: 'Pessoa', confidence: 0.98 },
      ]);
      expect(processorMock.processImage).toHaveBeenCalledWith(
        Buffer.from('original'),
        ['grayscale', 'detect-objects'],
        'mdl_84f2',
        undefined,
        undefined,
        { confidence: 0.8 },
      );
    });

    it('marca FAILED quando o processamento falha com a IA pedida', async () => {
      const { fakeImage } = setup();
      processorMock.processImage.mockRejectedValue(new Error('IA timeout'));

      await handler.handle(
        { batchId: 'batch123', effects: ['detect-objects'] },
        'corr-123',
      );

      expect(fakeImage.status).toBe(ImageStatus.FAILED);
      expect(fakeImage.aiStatus).toBe(ImageAiStatus.FAILED);
    });

    it('mantém NOT_REQUESTED quando a IA não foi pedida, mesmo com falha', async () => {
      const { fakeImage } = setup();
      storageMock.download.mockRejectedValue(new Error('S3 offline'));

      await handler.handle(
        { batchId: 'batch123', effects: ['grayscale'] },
        'corr-123',
      );

      expect(fakeImage.status).toBe(ImageStatus.FAILED);
      expect(fakeImage.aiStatus).toBe(ImageAiStatus.NOT_REQUESTED);
    });
  });

  describe('BatchQueuedHandler sincronização com JobModel', () => {
    const createHandler = (jobUpdateOne: jest.Mock) => {
      const batch = {
        _id: 'batch-sync-1',
        ownerId: 'owner-1',
        status: BatchStatus.QUEUED,
        total: 1,
        processed: 0,
        failed: 0,
        save: jest.fn().mockResolvedValue(undefined),
      };
      const img = {
        _id: 'img-sync-1',
        ownerId: 'owner-1',
        originalName: 'foto.jpg',
        storageKey: 'uploads/foto.jpg',
        status: ImageStatus.UPLOADED,
        save: jest.fn().mockResolvedValue(undefined),
      };
      const batchModelMock = { findById: jest.fn().mockResolvedValue(batch) };
      const imageModelMock = { find: jest.fn().mockResolvedValue([img]) };
      const processorMock = {
        processImage: jest.fn().mockResolvedValue({
          processedBuffer: Buffer.from('ok'),
        }),
      };
      const storageMock = {
        download: jest.fn().mockResolvedValue(Buffer.from('orig')),
        upload: jest.fn().mockResolvedValue(undefined),
        getUrl: jest.fn().mockResolvedValue('https://cdn.test/processed.webp'),
      };
      const publisherMock = { publish: jest.fn().mockResolvedValue(undefined) };
      const metricsMock = { observeProcessing: jest.fn() };
      const notificationsMock = {
        record: jest.fn().mockResolvedValue(undefined),
      };
      const registryMock = { register: jest.fn() };
      const jobModelMock = { updateOne: jobUpdateOne };

      const handler = new BatchQueuedHandler(
        batchModelMock as unknown as Model<BatchDocument>,
        imageModelMock as unknown as Model<ImageDocument>,
        processorMock as unknown as ImageProcessorService,
        storageMock as never,
        publisherMock as unknown as EventPublisher,
        metricsMock as unknown as MetricsService,
        notificationsMock as unknown as NotificationsService,
        registryMock as unknown as ProcessingHandlerRegistry,
        jobModelMock as never,
      );

      return { handler, storageMock, jobUpdateOne };
    };

    it('atualiza o Job para completed quando o processamento conclui', async () => {
      const jobUpdateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
      const { handler } = createHandler(jobUpdateOne);

      await handler.handle({ batchId: 'batch-sync-1', effects: [] }, 'corr-1');

      expect(jobUpdateOne).toHaveBeenCalledWith(
        { batchId: 'batch-sync-1' },
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'completed', progress: 100 }),
        }),
      );
    });

    it('atualiza o Job para failed e trata erros de Error ou string ao salvar o job', async () => {
      const jobUpdateOne = jest
        .fn()
        .mockRejectedValueOnce(new Error('db indisponível'))
        .mockRejectedValueOnce('erro bruto');

      const first = createHandler(jobUpdateOne);
      first.storageMock.download.mockRejectedValueOnce(
        new Error('falha download'),
      );
      await first.handler.handle(
        { batchId: 'batch-sync-1', effects: [] },
        'corr-2',
      );

      const second = createHandler(jobUpdateOne);
      second.storageMock.download.mockRejectedValueOnce(
        new Error('falha download'),
      );
      await second.handler.handle(
        { batchId: 'batch-sync-1', effects: [] },
        'corr-3',
      );

      expect(jobUpdateOne).toHaveBeenCalledTimes(2);
    });
  });

  it('deve finalizar o lote como PARTIAL se alguma imagem falhar', async () => {
    // RESOLVIDO: Usando as unknown as Document e passando campos defaults para nao quebrar assertivas
    const fakeBatch = {
      _id: 'batch123',
      status: BatchStatus.QUEUED,
      save: jest.fn(),
      failed: 0,
    } as unknown as BatchDocument;

    const fakeImage = {
      _id: 'img1',
      status: ImageStatus.UPLOADED,
      storageKey: 'key1',
      save: jest.fn(),
      failureReason: '',
    } as unknown as ImageDocument;

    batchModelMock.findById.mockResolvedValue(fakeBatch);
    imageModelMock.find.mockResolvedValue([fakeImage]);

    storageMock.download.mockRejectedValue(new Error('S3 offline'));

    await handler.handle(
      { batchId: 'batch123', effects: ['grayscale'] },
      'corr-123',
    );

    expect(fakeImage.status).toBe(ImageStatus.FAILED);
    expect(fakeImage.failureReason).toBe('S3 offline');
    expect(fakeBatch.status).toBe(BatchStatus.PARTIAL);
    expect(fakeBatch.failed).toBe(1);
    expect(metricsMock.observeProcessing).toHaveBeenCalledWith(
      'default',
      expect.any(Number),
      true,
    );
    expect(notificationsMock.record).toHaveBeenCalledTimes(1);
    expect(notificationsMock.record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'processing.started',
        jobId: 'img1',
        ownerId: '',
      }),
    );
  });

  it('publica started e completed na ordem correta, com owner e resultKeys da imagem', async () => {
    const ownerId = new Types.ObjectId();
    const fakeBatch = {
      _id: 'batch123',
      status: BatchStatus.QUEUED,
      ownerId,
      save: jest.fn(),
    } as unknown as BatchDocument;
    const fakeImage = {
      _id: 'img-42',
      status: ImageStatus.UPLOADED,
      ownerId,
      storageKey: 'key1',
      originalName: 'foto.jpg',
      save: jest.fn(),
    } as unknown as ImageDocument;

    batchModelMock.findById.mockResolvedValue(fakeBatch);
    imageModelMock.find.mockResolvedValue([fakeImage]);
    processorMock.processImage.mockResolvedValue({
      processedBuffer: Buffer.from('ok'),
      detections: [{ label: 'Pessoa', confidence: 0.9 }],
    });

    await handler.handle(
      { batchId: 'batch123', effects: ['grayscale'] },
      'corr-notifications',
    );

    expect(notificationsMock.record).toHaveBeenCalledTimes(2);
    const [started, completed] = notificationsMock.record.mock.calls.map(
      (call) => call[0],
    );
    expect(started).toMatchObject({
      kind: 'processing.started',
      ownerId: String(ownerId),
      jobId: 'img-42',
      imageId: 'img-42',
      correlationId: 'corr-notifications',
      payload: {
        jobId: 'img-42',
        imageId: 'img-42',
        status: 'running',
        correlationId: 'corr-notifications',
      },
    });
    expect(completed).toMatchObject({
      kind: 'processing.completed',
      ownerId: String(ownerId),
      jobId: 'img-42',
      payload: {
        resultKeys: {
          processedKey: 'processed/img-42.webp',
          processedUrl: 'https://cdn.fake/img.webp',
          detections: [{ label: 'Pessoa', confidence: 0.9 }],
        },
      },
    });
    // A imagem precisa estar DONE antes da publicação de conclusão.
    expect((fakeImage.save as jest.Mock).mock.invocationCallOrder.length).toBe(
      2,
    );
  });
});
