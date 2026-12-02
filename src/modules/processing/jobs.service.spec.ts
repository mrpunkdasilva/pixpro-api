import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { EventPublisher } from '../events/event-publisher';
import { ImageStatus } from '../images/enums/image.status.enum';
import { Image } from '../images/schemas/image.schema';
import { Batch } from '../batches/schemas/batch.schema';
import { ImagesService } from '../images/images.service';
import type { ImageDocument } from '../images/schemas/image.schema';
import type { EffectiveAiConfig } from '../projects/ai-config/effective-ai-config';
import { ParameterValidatorService } from '../projects/ai-config/parameter-validator.service';
import { ProjectAiConfigService } from '../projects/ai-config/project-ai-config.service';
import { Role } from '../users/enums/role.enum';
import { AiModelCatalogueService } from './ai/ai-model-catalogue.service';
import { JobStage } from './enums/job-stage.enum';
import { JobStatus } from './enums/job-status.enum';
import { JobsService, resolveJobOperation } from './jobs.service';
import { Job } from './schemas/job.schema';

describe('JobsService', () => {
  const ownerId = new Types.ObjectId();
  const imageId = new Types.ObjectId();
  const projectId = new Types.ObjectId();
  const user: AuthUser = {
    id: ownerId.toHexString(),
    email: 'owner@test.com',
    roles: [Role.USER],
    tokenVersion: 0,
  };
  const effective: EffectiveAiConfig = {
    modelId: 'mdl_detect',
    name: 'Detector',
    provider: 'PixPro',
    operation: 'detect-objects',
    parameters: { confidence: 0.8 },
    sources: {
      modelId: 'catalogue',
      parameters: { confidence: 'catalogue' },
    },
    resolvedAt: '2026-11-27T00:00:00.000Z',
  };
  const createdAt = new Date('2026-11-27T00:00:00.000Z');

  let service: JobsService;
  let findExec: jest.Mock;
  let listExec: jest.Mock;
  let countExec: jest.Mock;
  let aggregateExec: jest.Mock;
  let jobModel: Record<string, jest.Mock>;
  let images: { findImageForMutation: jest.Mock };
  let events: { publish: jest.Mock };
  let aiConfig: { getStored: jest.Mock; resolveForProject: jest.Mock };
  let validator: { resolveEffective: jest.Mock };
  let catalogue: Record<string, jest.Mock>;
  let image: ImageDocument;

  const buildJob = (overrides: Record<string, unknown> = {}) => ({
    _id: new Types.ObjectId(),
    jobId: 'job-uuid',
    imageId,
    ownerId,
    projectId: null,
    effect: 'detect-objects',
    modelId: 'mdl_detect',
    parameters: { confidence: 0.8 },
    effectiveAiConfig: effective,
    status: JobStatus.QUEUED,
    stage: JobStage.PREPARATION,
    correlationId: 'correlation-1',
    createdAt,
    ...overrides,
  });

  beforeEach(async () => {
    image = {
      _id: imageId,
      ownerId,
      projectId: null,
      effect: 'detect-objects',
      status: ImageStatus.UPLOADED,
    } as unknown as ImageDocument;
    findExec = jest.fn().mockResolvedValue(null);
    listExec = jest.fn().mockResolvedValue([]);
    countExec = jest.fn().mockResolvedValue(0);
    aggregateExec = jest.fn().mockResolvedValue([]);
    jobModel = {
      findOne: jest.fn().mockReturnValue({ exec: findExec }),
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          skip: jest.fn().mockReturnValue({
            limit: jest.fn().mockReturnValue({ exec: listExec }),
          }),
        }),
      }),
      countDocuments: jest.fn().mockReturnValue({ exec: countExec }),
      aggregate: jest.fn().mockReturnValue({ exec: aggregateExec }),
      create: jest.fn().mockImplementation((doc) =>
        Promise.resolve(
          buildJob({
            ...doc,
            jobId: 'job-uuid',
            correlationId: 'correlation-1',
          }),
        ),
      ),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    };
    images = { findImageForMutation: jest.fn().mockResolvedValue(image) };
    events = { publish: jest.fn().mockResolvedValue(undefined) };
    aiConfig = {
      getStored: jest.fn().mockResolvedValue({ modelId: null, parameters: {} }),
      resolveForProject: jest.fn().mockResolvedValue(effective),
    };
    validator = {
      resolveEffective: jest.fn().mockReturnValue({ effective, errors: [] }),
    };
    catalogue = {
      find: jest.fn().mockReturnValue({ id: 'mdl_detect' }),
      findForOperation: jest.fn().mockReturnValue({ id: 'mdl_detect' }),
      findDefault: jest.fn().mockReturnValue({ id: 'mdl_detect' }),
      validateParameters: jest.fn().mockReturnValue({ confidence: 0.8 }),
    };

    const module = await Test.createTestingModule({
      providers: [
        JobsService,
        { provide: getModelToken(Image.name), useValue: {} },
        { provide: getModelToken(Batch.name), useValue: {} },
        { provide: getModelToken(Job.name), useValue: jobModel },
        { provide: ImagesService, useValue: images },
        { provide: EventPublisher, useValue: events },
        { provide: ProjectAiConfigService, useValue: aiConfig },
        { provide: ParameterValidatorService, useValue: validator },
        { provide: AiModelCatalogueService, useValue: catalogue },
      ],
    }).compile();

    service = module.get(JobsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('enfileira uma nova execução sem alterar o job com falha', async () => {
    const failed = buildJob({
      status: JobStatus.FAILED,
      stage: JobStage.INFERENCE,
    });
    findExec.mockResolvedValueOnce(failed);

    const retried = await service.retry(failed.jobId, user);

    expect(jobModel.findOne).toHaveBeenCalledWith({
      jobId: failed.jobId,
      ownerId,
    });
    expect(jobModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        retryOf: failed._id,
        imageId,
        modelId: failed.modelId,
        parameters: failed.parameters,
        status: JobStatus.QUEUED,
        stage: JobStage.PREPARATION,
      }),
    );
    expect(retried.status).toBe(JobStatus.QUEUED);
    expect(failed).toMatchObject({
      stage: JobStage.INFERENCE,
      status: JobStatus.FAILED,
    });
  });

  it('reutiliza a execução filha para solicitações repetidas', async () => {
    const failed = buildJob({ status: JobStatus.FAILED });
    const retry = buildJob({
      status: JobStatus.COMPLETED,
      stage: JobStage.COMPLETED,
    });
    findExec.mockResolvedValueOnce(failed).mockResolvedValueOnce(retry);

    await expect(service.retry(failed.jobId, user)).resolves.toMatchObject({
      id: String(retry._id),
      status: JobStatus.COMPLETED,
      duplicate: true,
    });
    expect(jobModel.create).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('retorna o job concorrente quando outro retry venceu a disputa pelo índice', async () => {
    const failed = buildJob({ status: JobStatus.FAILED });
    const child = buildJob({ jobId: 'retry-uuid' });
    findExec
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(child);
    jobModel.create.mockRejectedValueOnce({ code: 11000 });

    await expect(service.retry(failed.jobId, user)).resolves.toMatchObject({
      jobId: child.jobId,
      status: JobStatus.QUEUED,
      duplicate: true,
    });
    expect(events.publish).toHaveBeenCalledTimes(1);
  });

  it('reutiliza o retry quando ele se torna ativo entre as consultas', async () => {
    const failed = buildJob({ status: JobStatus.FAILED });
    const child = buildJob({ jobId: 'retry-uuid', status: JobStatus.RUNNING });
    findExec
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(child)
      .mockResolvedValueOnce(child);

    await expect(service.retry(failed.jobId, user)).resolves.toMatchObject({
      jobId: child.jobId,
      status: JobStatus.RUNNING,
      duplicate: true,
    });
    expect(jobModel.create).not.toHaveBeenCalled();
  });

  it('recusa o retry de um job que ainda está em execução', async () => {
    const active = buildJob({ status: JobStatus.RUNNING });
    findExec.mockResolvedValueOnce(active);
    await expect(service.retry(active.jobId, user)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(jobModel.create).not.toHaveBeenCalled();
  });

  it('recusa o retry quando outra execução da imagem já está ativa', async () => {
    const failed = buildJob({ status: JobStatus.FAILED });
    const active = buildJob({ status: JobStatus.RUNNING });
    findExec
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(active);
    await expect(service.retry(failed.jobId, user)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(jobModel.create).not.toHaveBeenCalled();
  });

  it('recusa o retry quando o original já foi expirado', async () => {
    const failed = buildJob({ status: JobStatus.FAILED });
    findExec.mockResolvedValueOnce(failed);
    image.status = ImageStatus.EXPIRED;
    await expect(service.retry(failed.jobId, user)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(jobModel.create).not.toHaveBeenCalled();
  });

  it('mantém o retry salvo quando a publicação falha para que o próximo clique possa reenfileirá-lo', async () => {
    const failed = buildJob({ status: JobStatus.FAILED });
    findExec.mockResolvedValueOnce(failed);
    const error = new Error('Kafka indisponível');
    events.publish.mockRejectedValueOnce(error);
    await expect(service.retry(failed.jobId, user)).rejects.toBe(error);
    expect(jobModel.deleteOne).not.toHaveBeenCalled();
  });

  it('oculta jobs fora do escopo do usuário', async () => {
    await expect(service.get('outro-job', user)).rejects.toMatchObject({
      status: 404,
    });
    expect(jobModel.findOne).toHaveBeenCalledWith({
      jobId: 'outro-job',
      ownerId,
    });
  });

  it('mapeia efeitos conhecidos e mantém efeitos outros sem operação', () => {
    expect(resolveJobOperation('object-detection')).toBe('detect-objects');
    expect(resolveJobOperation('detect-objects')).toBe('detect-objects');
    expect(resolveJobOperation('remove-background')).toBe('remove-background');
    expect(resolveJobOperation('upscale')).toBe('upscale');
    expect(resolveJobOperation('enhance')).toBeUndefined();
    expect(resolveJobOperation(undefined)).toBeUndefined();
  });

  it('cria um job queued, publica processing.requested e devolve 202', async () => {
    const dto = {
      effect: 'detect-objects',
      parameters: { confidence: 0.8 },
    };

    const response = await service.start('image-1', dto, user);

    expect(images.findImageForMutation).toHaveBeenCalledWith('image-1', user);
    expect(jobModel.findOne).toHaveBeenCalledWith({
      imageId,
      status: { $in: [JobStatus.QUEUED, JobStatus.RUNNING] },
    });
    expect(jobModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: expect.any(String),
        imageId,
        ownerId,
        projectId: null,
        effect: 'detect-objects',
        modelId: 'mdl_detect',
        parameters: { confidence: 0.8 },
        effectiveAiConfig: effective,
        status: JobStatus.QUEUED,
        stage: JobStage.PREPARATION,
        correlationId: expect.any(String),
      }),
    );
    expect(events.publish).toHaveBeenCalledWith(
      'pixpro.images.events',
      expect.objectContaining({
        type: 'processing.requested',
        payload: expect.objectContaining({
          jobId: 'job-uuid',
          imageId: imageId.toHexString(),
          ownerId: ownerId.toHexString(),
          modelId: 'mdl_detect',
          effect: 'detect-objects',
          parameters: { confidence: 0.8 },
          duplicate: false,
        }),
      }),
    );
    expect(response).toMatchObject({
      id: expect.any(String),
      jobId: 'job-uuid',
      imageId: imageId.toHexString(),
      effect: 'detect-objects',
      modelId: 'mdl_detect',
      status: JobStatus.QUEUED,
      stage: JobStage.PREPARATION,
      parameters: { confidence: 0.8 },
      effectiveAiConfig: effective,
      correlationId: 'correlation-1',
      duplicate: false,
      progress: 0,
      attempt: 1,
      createdAt,
    });
  });

  it('devolve o job ativo existente com duplicate true e republish processing.requested', async () => {
    const existing = buildJob({ correlationId: 'existing-correlation' });
    findExec.mockResolvedValue(existing);

    const response = await service.start(
      'image-1',
      { effect: 'upscale' },
      user,
    );

    expect(jobModel.create).not.toHaveBeenCalled();
    expect(events.publish).toHaveBeenCalledWith(
      'pixpro.images.events',
      expect.objectContaining({
        type: 'processing.requested',
        payload: expect.objectContaining({
          jobId: existing.jobId,
          duplicate: true,
        }),
      }),
    );
    expect(response).toMatchObject({
      jobId: existing.jobId,
      correlationId: 'existing-correlation',
      duplicate: true,
      progress: 0,
      attempt: 1,
    });
  });

  it('recupera o job ativo após conflito de índice sem apagá-lo na falha de publish', async () => {
    const existing = buildJob();
    jobModel.create.mockRejectedValue({ code: 11000 });
    findExec.mockResolvedValueOnce(null).mockResolvedValueOnce(existing);
    events.publish.mockRejectedValue(new Error('kafka indisponível'));

    await expect(
      service.start('image-1', { effect: 'detect-objects' }, user),
    ).rejects.toThrow('kafka indisponível');

    expect(events.publish).toHaveBeenCalledWith(
      'pixpro.images.events',
      expect.objectContaining({
        payload: expect.objectContaining({ duplicate: true }),
      }),
    );
    expect(jobModel.deleteOne).not.toHaveBeenCalled();
  });

  it('apaga somente o job recém-criado quando a publicação falha', async () => {
    const created = buildJob();
    jobModel.create.mockResolvedValue(created);
    events.publish.mockRejectedValue(new Error('kafka indisponível'));

    await expect(
      service.start('image-1', { effect: 'detect-objects' }, user),
    ).rejects.toThrow('kafka indisponível');
    expect(jobModel.deleteOne).toHaveBeenCalledWith({
      _id: created._id,
      status: JobStatus.QUEUED,
    });
  });

  it('usa a configuração do projeto quando a imagem pertence a um projeto', async () => {
    const projectEffective = {
      ...effective,
      sources: {
        modelId: 'project' as const,
        parameters: { confidence: 'project' as const },
      },
    };
    image.projectId = projectId;
    aiConfig.getStored.mockResolvedValue({
      modelId: 'mdl_detect',
      parameters: { confidence: 0.8 },
    });
    aiConfig.resolveForProject.mockResolvedValue(projectEffective);

    await service.start('image-1', { effect: 'detect-objects' }, user);

    expect(aiConfig.getStored).toHaveBeenCalledWith(projectId.toHexString());
    expect(aiConfig.resolveForProject).toHaveBeenCalledWith(
      projectId.toHexString(),
      { operation: 'detect-objects' },
    );
    expect(validator.resolveEffective).not.toHaveBeenCalled();
    expect(jobModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        parameters: { confidence: 0.8 },
        effectiveAiConfig: projectEffective,
      }),
    );
  });

  it('propaga erro de parâmetros desconhecidos antes de criar o job', async () => {
    catalogue.validateParameters.mockImplementation(() => {
      throw new UnprocessableEntityException('Parâmetro desconhecido');
    });

    await expect(
      service.start(
        'image-1',
        { modelId: 'mdl_detect', parameters: { unknown: 1 } },
        user,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(jobModel.create).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('rejeita imagem sem original com 409', async () => {
    image.status = ImageStatus.EXPIRED;

    await expect(
      service.start('image-1', { effect: 'detect-objects' }, user),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(jobModel.create).not.toHaveBeenCalled();
  });

  describe('listJobs', () => {
    it('lista jobs paginados com summary, queuePosition e detalhes de falha', async () => {
      const queuedJob = buildJob({ status: JobStatus.QUEUED });
      const failedJob = buildJob({
        status: JobStatus.FAILED,
        failureCode: 'PROVIDER_TIMEOUT',
        failureReason: 'Timeout no provedor',
      });
      listExec.mockResolvedValue([queuedJob, failedJob]);
      countExec
        .mockResolvedValueOnce(2) // total paginado
        .mockResolvedValueOnce(3); // 3 jobs na frente do queuedJob
      aggregateExec.mockResolvedValue([
        { _id: JobStatus.QUEUED, count: 1 },
        { _id: JobStatus.FAILED, count: 1 },
      ]);

      const result = await service.listJobs(
        {
          page: 1,
          limit: 10,
          status: JobStatus.QUEUED,
          imageId: imageId.toHexString(),
        },
        user,
      );

      expect(jobModel.find).toHaveBeenCalledWith({
        ownerId,
        imageId,
        status: JobStatus.QUEUED,
      });
      expect(result.total).toBe(2);
      expect(result.summary).toEqual({
        queued: 1,
        running: 0,
        completed: 0,
        failed: 1,
      });
      expect(result.items[0]).toMatchObject({
        id: String(queuedJob._id),
        queuePosition: 4,
        failureReason: null,
        suggestedAction: null,
      });
      expect(result.items[1]).toMatchObject({
        id: String(failedJob._id),
        queuePosition: null,
        failureReason: 'Timeout no provedor',
        suggestedAction:
          'Aguarde alguns instantes e tente reprocessar novamente.',
      });
    });

    it('usa paginação padrão quando query está vazia e não consulta fila sem jobs queued', async () => {
      const completedJob = buildJob({ status: JobStatus.COMPLETED });
      listExec.mockResolvedValue([completedJob]);
      countExec.mockResolvedValueOnce(1);
      aggregateExec.mockResolvedValue([{ _id: JobStatus.COMPLETED, count: 1 }]);

      const result = await service.listJobs({}, user);

      expect(result.page).toBe(1);
      expect(result.limit).toBe(10);
      expect(result.items[0].queuePosition).toBeNull();
      expect(jobModel.countDocuments).toHaveBeenCalledTimes(1);
    });
  });

  describe('retry', () => {
    it('preserva projectId no retry e filtra listJobs apenas por status sem imageId', async () => {
      const parentId = new Types.ObjectId();
      const projectJob = buildJob({
        status: JobStatus.COMPLETED,
        projectId,
        parentJobId: parentId,
        modelId: 'mdl_detect',
      });
      image.projectId = projectId;
      findExec.mockResolvedValueOnce(projectJob).mockResolvedValueOnce(null);
      countExec.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

      const retried = await service.retry(String(projectJob._id), {}, user);
      expect(retried.parentJobId).toBe(String(projectJob._id));

      listExec.mockResolvedValueOnce([projectJob]);
      countExec.mockResolvedValueOnce(1);
      aggregateExec.mockResolvedValueOnce([
        { _id: JobStatus.COMPLETED, count: 1 },
      ]);

      const listed = await service.listJobs(
        { status: JobStatus.COMPLETED },
        user,
      );
      expect(listed.items[0].parentJobId).toBe(String(parentId));
    });

    it('cobre fallbacks de modelId nulo, progress/attempt indefinidos e status desconhecido no summary', async () => {
      const bareJob = buildJob({
        status: JobStatus.FAILED,
        modelId: null,
        effectiveAiConfig: null,
        progress: undefined,
        attempt: undefined,
        projectId: null,
      });
      findExec.mockResolvedValueOnce(bareJob).mockResolvedValueOnce(null);
      countExec.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

      const retried = await service.retry(String(bareJob._id), {}, user);
      expect(retried.modelId).toBe('mdl_detect');

      listExec.mockResolvedValueOnce([bareJob]);
      countExec.mockResolvedValueOnce(1);
      aggregateExec.mockResolvedValueOnce([
        { _id: 'unknown_status' as JobStatus, count: 5 },
      ]);

      const listed = await service.listJobs({}, user);
      expect(listed.summary).toEqual({
        queued: 0,
        running: 0,
        completed: 0,
        failed: 0,
      });
      expect(listed.items[0]).toMatchObject({
        modelId: null,
        effectiveAiConfig: null,
        progress: 0,
        attempt: 1,
      });
    });

    it('retorna 404 para id inválido ou job inexistente', async () => {
      await expect(
        service.retry('invalid-id', {}, user),
      ).rejects.toBeInstanceOf(NotFoundException);

      findExec.mockResolvedValueOnce(null);
      await expect(
        service.retry(new Types.ObjectId().toHexString(), {}, user),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('retorna 409 se o job original ainda estiver ativo', async () => {
      const activeJob = buildJob({ status: JobStatus.RUNNING });
      findExec.mockResolvedValueOnce(activeJob);

      await expect(
        service.retry(String(activeJob._id), {}, user),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('retorna 409 se a imagem não for reprocessável ou já tiver job ativo', async () => {
      const failedJob = buildJob({ status: JobStatus.FAILED });
      findExec.mockResolvedValueOnce(failedJob);
      image.status = ImageStatus.EXPIRED;

      await expect(
        service.retry(String(failedJob._id), {}, user),
      ).rejects.toBeInstanceOf(ConflictException);

      image.status = ImageStatus.UPLOADED;
      findExec
        .mockResolvedValueOnce(failedJob)
        .mockResolvedValueOnce(buildJob({ status: JobStatus.QUEUED }));

      await expect(
        service.retry(String(failedJob._id), {}, user),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('retorna 422 quando a cadeia já atingiu o limite de 3 tentativas', async () => {
      const failedJob = buildJob({ status: JobStatus.FAILED, attempt: 3 });
      findExec.mockResolvedValueOnce(failedJob).mockResolvedValueOnce(null);
      countExec.mockResolvedValueOnce(3);

      await expect(
        service.retry(String(failedJob._id), {}, user),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(jobModel.create).not.toHaveBeenCalled();
    });

    it('cria novo job preservando o anterior com novos parâmetros e attempt incrementado', async () => {
      const rootId = new Types.ObjectId();
      const failedJob = buildJob({
        status: JobStatus.FAILED,
        rootJobId: rootId,
        attempt: 1,
      });
      findExec.mockResolvedValueOnce(failedJob).mockResolvedValueOnce(null);
      countExec
        .mockResolvedValueOnce(1) // chainCount
        .mockResolvedValueOnce(0); // ahead na fila

      const result = await service.retry(
        String(failedJob._id),
        {
          effect: 'upscale',
          modelId: 'mdl_upscale',
          parameters: { scale: 2 },
        },
        user,
      );

      expect(jobModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          imageId,
          ownerId,
          effect: 'upscale',
          rootJobId: rootId,
          parentJobId: failedJob._id,
          attempt: 2,
          status: JobStatus.QUEUED,
        }),
      );
      expect(events.publish).toHaveBeenCalledWith(
        'pixpro.images.events',
        expect.objectContaining({ type: 'processing.requested' }),
      );
      expect(result).toMatchObject({
        rootJobId: String(rootId),
        parentJobId: String(failedJob._id),
        attempt: 2,
        queuePosition: 1,
      });
    });

    it('herda efeito, modelo e parâmetros do job original quando DTO vem vazio', async () => {
      const completedJob = buildJob({
        status: JobStatus.COMPLETED,
        modelId: 'mdl_detect',
        parameters: { confidence: 0.7 },
      });
      findExec.mockResolvedValueOnce(completedJob).mockResolvedValueOnce(null);
      countExec.mockResolvedValueOnce(1).mockResolvedValueOnce(1);

      const result = await service.retry(String(completedJob._id), {}, user);

      expect(jobModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          effect: completedJob.effect,
          rootJobId: completedJob._id,
          parentJobId: completedJob._id,
          attempt: 2,
        }),
      );
      expect(result.queuePosition).toBe(2);
    });
  });
});
