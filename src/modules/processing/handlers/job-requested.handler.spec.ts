import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { Batch } from '../../batches/schemas/batch.schema';
import { BatchStatus } from '../../batches/enums/batch.status.enum';
import { EventPublisher } from '../../events/event-publisher';
import { ImageAiStatus } from '../../images/enums/image-ai-status.enum';
import { ImageStatus } from '../../images/enums/image.status.enum';
import { Image } from '../../images/schemas/image.schema';
import { JobStage } from '../enums/job-stage.enum';
import { JobStatus } from '../enums/job-status.enum';
import { JobRequestedHandler } from './job-requested.handler';
import { ProcessingHandlerRegistry } from '../processing-handler.registry';
import { Job } from '../schemas/job.schema';

describe('JobRequestedHandler', () => {
  const ownerId = new Types.ObjectId();
  const imageId = new Types.ObjectId();
  const jobDocumentId = new Types.ObjectId();
  const projectId = new Types.ObjectId();
  const job = {
    _id: jobDocumentId,
    jobId: 'job-uuid',
    imageId,
    ownerId,
    projectId: null,
    effect: 'detect-objects',
    modelId: 'mdl_detect',
    parameters: { confidence: 0.8 },
    effectiveAiConfig: { modelId: 'mdl_detect' },
  };

  let handler: JobRequestedHandler;
  let jobModel: Record<string, jest.Mock>;
  let batchModel: Record<string, jest.Mock>;
  let imageModel: Record<string, jest.Mock>;
  let events: { publish: jest.Mock };
  let registry: { register: jest.Mock };
  let claimExec: jest.Mock;

  beforeEach(async () => {
    claimExec = jest.fn().mockResolvedValue(job);
    jobModel = {
      findOneAndUpdate: jest.fn().mockReturnValue({ exec: claimExec }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    batchModel = {
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    imageModel = {
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    events = { publish: jest.fn().mockResolvedValue(undefined) };
    registry = { register: jest.fn() };

    const module = await Test.createTestingModule({
      providers: [
        JobRequestedHandler,
        { provide: getModelToken(Job.name), useValue: jobModel },
        { provide: getModelToken(Batch.name), useValue: batchModel },
        { provide: getModelToken(Image.name), useValue: imageModel },
        { provide: EventPublisher, useValue: events },
        { provide: ProcessingHandlerRegistry, useValue: registry },
      ],
    }).compile();

    handler = module.get(JobRequestedHandler);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('registra o handler processing.requested no registry', () => {
    expect(registry.register).toHaveBeenCalledWith(
      'processing.requested',
      expect.any(Function),
    );
  });

  it('reclama o job, cria o lote, atualiza a imagem e publica BatchQueued', async () => {
    const registered = registry.register.mock.calls[0][1];

    await registered({
      payload: { jobId: 'job-uuid' },
      correlationId: 'correlation-1',
    });

    const [filter, update] = jobModel.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ jobId: 'job-uuid', status: JobStatus.QUEUED });
    expect(update.$set).toEqual({
      status: JobStatus.RUNNING,
      stage: JobStage.PREPARATION,
    });

    const batchId = jobDocumentId;
    expect(jobModel.updateOne).toHaveBeenCalledWith(
      { _id: jobDocumentId, status: JobStatus.RUNNING },
      { $set: { batchId } },
    );
    expect(batchModel.updateOne).toHaveBeenCalledWith(
      { _id: batchId },
      {
        $setOnInsert: expect.objectContaining({
          ownerId,
          sourceImageId: imageId,
          effects: ['detect-objects'],
          modelId: 'mdl_detect',
          parameters: { confidence: 0.8 },
          total: 1,
          status: BatchStatus.QUEUED,
        }),
      },
      { upsert: true },
    );
    expect(
      batchModel.updateOne.mock.calls[0][1].$setOnInsert,
    ).not.toHaveProperty('projectId');
    expect(imageModel.updateOne).toHaveBeenCalledWith(
      { _id: imageId, deleted: false },
      {
        $set: {
          status: ImageStatus.PROCESSING,
          batchId,
          aiStatus: ImageAiStatus.PENDING,
        },
      },
    );
    expect(events.publish).toHaveBeenCalledWith(
      'pixpro.images.events',
      expect.objectContaining({
        type: 'BatchQueued',
        correlationId: 'correlation-1',
        payload: expect.objectContaining({
          batchId: String(batchId),
          total: 1,
          effects: ['detect-objects'],
          correlationId: 'correlation-1',
        }),
      }),
    );
  });

  it('não cria lote quando o job já foi reclamado', async () => {
    claimExec.mockResolvedValue(null);

    await handler.handle('job-uuid', 'correlation-1');

    expect(batchModel.updateOne).not.toHaveBeenCalled();
    expect(imageModel.updateOne).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('inclui projectId no lote quando a imagem pertence a um projeto', async () => {
    claimExec.mockResolvedValue({ ...job, projectId });

    await handler.handle('job-uuid', 'correlation-1');

    expect(batchModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      { $setOnInsert: expect.objectContaining({ projectId }) },
      { upsert: true },
    );
    expect(events.publish).toHaveBeenCalledWith(
      'pixpro.images.events',
      expect.objectContaining({
        payload: expect.objectContaining({
          projectId: projectId.toHexString(),
        }),
      }),
    );
  });

  it('persiste uma única falha na preparação quando a publicação é rejeitada', async () => {
    events.publish.mockRejectedValue(new Error('publicação inválida'));

    await handler.handle('job-uuid', 'correlation-1');

    expect(events.publish).toHaveBeenCalledTimes(1);
    expect(jobModel.updateOne).toHaveBeenLastCalledWith(
      { _id: jobDocumentId, status: JobStatus.RUNNING },
      {
        $set: expect.objectContaining({
          status: JobStatus.FAILED,
          stage: JobStage.PREPARATION,
          failureCode: 'PROCESSING_FAILED',
          failureMessage: expect.any(String),
          retryCount: 0,
        }),
      },
    );
  });
});
