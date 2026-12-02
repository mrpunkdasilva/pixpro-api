import { getModelToken } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import sharp from 'sharp';
import request from 'supertest';
import type { AuthIntegrationApp } from '../../../test/support/auth-integration-app';
import { Batch, type BatchDocument } from './schemas/batch.schema';
import { Image, type ImageDocument } from '../images/schemas/image.schema';
import { ImageAiStatus } from '../images/enums/image-ai-status.enum';
import { Project } from '../projects/schemas/project.schema';
import { STORAGE_PROVIDER } from '../storage/storage.tokens';
import type { StorageProvider } from '../storage/storage-provider.interface';
import { Job } from '../processing/schemas/job.schema';
import { Notification } from '../notifications/schemas/notification.schema';
import { ImageStatus } from '../images/enums/image.status.enum';
import { ImageFailureCode } from '../images/enums/image-failure-code.enum';
import { ProcessingHandlerRegistry } from '../processing/processing-handler.registry';
import { EventPublisher } from '../events/event-publisher';
import type { InMemoryEventPublisher } from '../events/in-memory-event-publisher';

// O detector de formato ESM roda pelo loader nativo, fora da VM do Jest.
jest.mock('load-esm', () => ({
  loadEsm: async (url: string): Promise<unknown> => {
    const nodeRequire = process
      .getBuiltinModule('node:module')!
      .createRequire(__filename);
    const target = url.startsWith('file:')
      ? process.getBuiltinModule('node:url')!.fileURLToPath(url)
      : url;
    return nodeRequire(target) as unknown;
  },
}));

describe('Seleção de modelo de IA em um lote', () => {
  const ip = '127.0.0.54';
  const email = `${randomUUID()}@ai-model-catalogue.test`;
  const password = 'Senha1234';
  const redisKeys = [
    `rl:register:ip:${ip}`,
    `login:fail:ip:${ip}`,
    `login:fail:email:${email}`,
  ];
  let ctx: AuthIntegrationApp;
  let ownerId: Types.ObjectId;
  let projectId: string;
  let token: string;
  let png: Buffer;
  let batches: Model<BatchDocument>;
  const inference = jest.fn();
  let cutout: Buffer;
  let enlarged: Buffer;
  let inferenceUnavailable = false;
  const provider = createServer((req, res) => {
    inference(req.method, req.url);
    req.resume();
    if (inferenceUnavailable) {
      res.writeHead(503).end();
      return;
    }
    if (req.url === '/remove-background' || req.url === '/upscale') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(req.url === '/upscale' ? enlarged : cutout);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        predictions: [{ label: 'from-selected-model', confidence: 0.9 }],
      }),
    );
  });

  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      provider.once('error', reject).listen(0, '127.0.0.1', resolve);
    });
    const address = provider.address();
    if (!address || typeof address === 'string')
      throw new Error('Porta de inferência indisponível');
    process.env.BCRYPT_COST = '4';
    process.env.AI_MODEL_CATALOGUE = JSON.stringify([
      {
        id: 'mdl_84f2',
        name: 'Rápido',
        provider: 'Teste',
        description: 'Menor latência',
        endpoint: `http://127.0.0.1:${address.port}/detect`,
      },
      {
        id: 'mdl_6be1',
        name: 'U²-Net Lite',
        provider: 'Teste',
        description: 'Remoção de fundo em CPU',
        operation: 'remove-background',
        endpoint: `http://127.0.0.1:${address.port}/remove-background`,
      },
      {
        id: 'mdl_3df7',
        name: 'Real-ESRGAN x2plus',
        provider: 'Teste',
        description: 'Ampliação de 2×',
        operation: 'upscale',
        endpoint: `http://127.0.0.1:${address.port}/upscale`,
      },
    ]);
    const { createAuthIntegrationApp } =
      await import('../../../test/support/auth-integration-app');
    ctx = await createAuthIntegrationApp(ip);
    batches = ctx.app.get(getModelToken(Batch.name));
    await ctx.redis.del(...redisKeys);
    const created = await ctx
      .post('/api/auth/register', { name: 'Fotógrafa', email, password })
      .expect(201);
    ownerId = new Types.ObjectId(created.body.id as string);
    const login = await ctx
      .post('/api/auth/login', { email, password })
      .expect(200);
    token = login.body.accessToken as string;
    const project = await request(ctx.url)
      .post('/api/projects')
      .auth(token, { type: 'bearer' })
      .send({ name: 'Projeto de teste de modelos' })
      .expect(201);
    projectId = project.body.id as string;
    png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();
    cutout = await sharp({
      create: { width: 4, height: 4, channels: 4, background: '#ff000000' },
    })
      .png()
      .toBuffer();
    enlarged = await sharp(png).resize(8, 8).png().toBuffer();
  }, 45_000);

  afterAll(async () => {
    if (provider.listening)
      await new Promise<void>((resolve) => provider.close(() => resolve()));
    if (!ctx) return;
    try {
      if (ownerId) {
        const images = ctx.app.get<Model<ImageDocument>>(
          getModelToken(Image.name),
        );
        const storage = ctx.app.get<StorageProvider>(STORAGE_PROVIDER);
        for (const image of await images.find({ ownerId })) {
          await storage.delete(image.storageKey);
          if (image.processedKey) await storage.delete(image.processedKey);
        }
        await images.deleteMany({ ownerId });
        await batches.deleteMany({ ownerId });
        await ctx.app
          .get<Model<Job>>(getModelToken(Job.name))
          .deleteMany({ ownerId });
        await ctx.app
          .get<Model<Notification>>(getModelToken(Notification.name))
          .deleteMany({ ownerId: String(ownerId) });
        await ctx.app
          .get<Model<Project>>(getModelToken(Project.name))
          .deleteMany({ ownerId });
      }
      await ctx.userModel.deleteOne({ email });
      await ctx.redis.del(...redisKeys);
    } finally {
      await ctx.app.close();
    }
  });

  const upload = (modelId?: string, effects = 'enhance') => {
    const uploadRequest = request(ctx.url)
      .post(`/api/projects/${projectId}/batches`)
      .auth(token, { type: 'bearer' })
      .field('effects', effects);
    if (modelId !== undefined) uploadRequest.field('modelId', modelId);
    return uploadRequest.attach('files', png, {
      filename: 'modelo.png',
      contentType: 'image/png',
    });
  };

  it('expõe apenas os campos públicos para um usuário autenticado', async () => {
    const url = '/api/ai-models';
    await request(ctx.url).get(url).expect(401);
    await request(ctx.url)
      .get(url)
      .auth(token, { type: 'bearer' })
      .expect(200, [
        {
          id: 'mdl_84f2',
          name: 'Rápido',
          provider: 'Teste',
          description: 'Menor latência',
          operation: 'detect-objects',
          parameters: {},
        },
        {
          id: 'mdl_6be1',
          name: 'U²-Net Lite',
          provider: 'Teste',
          description: 'Remoção de fundo em CPU',
          operation: 'remove-background',
          parameters: {},
        },
        {
          id: 'mdl_3df7',
          name: 'Real-ESRGAN x2plus',
          provider: 'Teste',
          description: 'Ampliação de 2×',
          operation: 'upscale',
          parameters: {},
        },
      ]);
  });

  it('retorna o erro padrão de validação e não cria lote com modelo desconhecido', async () => {
    const before = await batches.countDocuments({ ownerId });
    const response = await upload('Teste').expect(400);
    expect(response.body).toMatchObject({
      statusCode: 400,
      message: 'Modelo de IA desconhecido.',
      errors: [{ field: 'modelId', reason: expect.any(String) }],
      requestId: expect.any(String),
    });
    expect(await batches.countDocuments({ ownerId })).toBe(before);
  });

  it('persiste a escolha no MongoDB e usa o modelo durante o processamento', async () => {
    const response = await upload('mdl_84f2');
    expect({ status: response.status, body: response.body }).toMatchObject({
      status: 202,
      body: { batchId: expect.any(String) },
    });
    const job = await batches.findById(response.body.batchId).lean().exec();
    expect(job).toMatchObject({ modelId: 'mdl_84f2', effects: ['enhance'] });
    const publisher = ctx.app.get<InMemoryEventPublisher>(EventPublisher);
    const queued = publisher.published.find(
      ({ payload }) => payload.type === 'BatchQueued',
    );
    expect(queued).toBeDefined();
    await ctx.app.get(ProcessingHandlerRegistry).dispatch({
      eventId: 'integration',
      correlationId: 'integration',
      occurredAt: new Date().toISOString(),
      type: 'BatchQueued',
      version: 1,
      payload: queued?.payload.payload,
    });
    expect(inference).toHaveBeenCalledWith('POST', '/detect');
    const image = await ctx.app
      .get<Model<ImageDocument>>(getModelToken(Image.name))
      .findOne({ batchId: job?._id })
      .lean()
      .exec();
    expect(image).toMatchObject({
      status: 'DONE',
      aiStatus: ImageAiStatus.DONE,
      detections: [{ label: 'from-selected-model', confidence: 0.9 }],
    });
  });

  it('escolhe o modelo de detecção automaticamente e aceita o efeito do Web', async () => {
    const response = await upload(undefined, 'object-detection').expect(202);
    const job = await batches.findById(response.body.batchId).lean().exec();
    expect(job).toMatchObject({
      modelId: 'mdl_84f2',
      effects: ['detect-objects'],
    });
  });

  it('salva os dois modelos efetivos quando o lote solicita ambas as operações', async () => {
    const response = await upload(
      undefined,
      'remove-background,detect-objects',
    ).expect(202);
    const job = await batches.findById(response.body.batchId).lean().exec();
    expect(job).toMatchObject({
      modelId: 'mdl_84f2',
      backgroundModelId: 'mdl_6be1',
    });
  });

  it('usa o modelo escolhido como principal mesmo quando ele não é o detector', async () => {
    const response = await upload(
      'mdl_6be1',
      'remove-background,detect-objects',
    ).expect(202);
    const job = await batches.findById(response.body.batchId).lean().exec();

    expect(job).toMatchObject({
      modelId: 'mdl_6be1',
      backgroundModelId: 'mdl_6be1',
      effectiveAiConfig: { modelId: 'mdl_6be1' },
    });
  });

  it('rejeita um detector explícito para uma solicitação de remoção de fundo', async () => {
    const response = await upload('mdl_84f2', 'remove-background').expect(400);
    expect(response.body.errors).toEqual([
      { field: 'modelId', reason: expect.stringContaining('incompatível') },
    ]);
  });

  it('escolhe U²-Net automaticamente e grava WebP transparente', async () => {
    inference.mockClear();
    const response = await upload(undefined, 'remove-background').expect(202);
    const job = await batches.findById(response.body.batchId).lean().exec();
    expect(job).toMatchObject({
      modelId: 'mdl_6be1',
      effects: ['remove-background'],
    });
    const publisher = ctx.app.get<InMemoryEventPublisher>(EventPublisher);
    const queued = publisher.published.at(-1)?.payload;
    await ctx.app.get(ProcessingHandlerRegistry).dispatch({
      eventId: 'integration-background',
      correlationId: 'integration-background',
      occurredAt: new Date().toISOString(),
      type: 'BatchQueued',
      version: 1,
      payload: queued?.payload,
    });
    expect(inference.mock.calls).toEqual([['POST', '/remove-background']]);
    const image = await ctx.app
      .get<Model<ImageDocument>>(getModelToken(Image.name))
      .findOne({ batchId: job?._id })
      .orFail()
      .exec();
    expect(image).toMatchObject({
      status: 'DONE',
      aiStatus: ImageAiStatus.DONE,
    });
    const storage = ctx.app.get<StorageProvider>(STORAGE_PROVIDER);
    const output = await storage.download(image.processedKey!);
    expect(await sharp(output).metadata()).toMatchObject({
      format: 'webp',
      hasAlpha: true,
    });
  });

  it('salva o modelo de ampliação e reprocessa o mesmo original sem mover a imagem de lote', async () => {
    inference.mockClear();
    const response = await upload(undefined, 'upscale').expect(202);
    const job = await batches.findById(response.body.batchId).orFail();
    expect(job.modelId).toBe('mdl_3df7');
    const dispatchLatest = async () => {
      const publisher = ctx.app.get<InMemoryEventPublisher>(EventPublisher);
      await ctx.app.get(ProcessingHandlerRegistry).dispatch({
        eventId: randomUUID(),
        correlationId: 'integration-upscale',
        occurredAt: new Date().toISOString(),
        type: 'BatchQueued',
        version: 1,
        payload: publisher.published.at(-1)?.payload.payload,
      });
    };
    await dispatchLatest();
    const images = ctx.app.get<Model<ImageDocument>>(getModelToken(Image.name));
    const image = await images.findOne({ batchId: job._id }).orFail();
    expect(image).toMatchObject({ status: 'DONE', effect: 'upscale' });
    const storage = ctx.app.get<StorageProvider>(STORAGE_PROVIDER);
    const output = await storage.download(image.processedKey!);
    expect(await sharp(output).metadata()).toMatchObject({
      format: 'webp',
      width: 8,
      height: 8,
    });

    await request(ctx.url)
      .post(`/api/images/${image.id}/reprocess`)
      .auth(token, { type: 'bearer' })
      .send({ effect: 'upscale' })
      .expect(200);
    const retry = await batches.findOne({ sourceImageId: image._id }).orFail();
    expect(retry.modelId).toBe('mdl_3df7');
    await dispatchLatest();
    const updated = await images.findById(image._id).orFail();
    expect(updated.status).toBe('DONE');
    expect(String(updated.batchId)).toBe(String(job._id));
    expect(inference.mock.calls).toEqual([
      ['POST', '/upscale'],
      ['POST', '/upscale'],
    ]);
  });
  it('exibe o envio com inferência indisponível e permite repetir após a recuperação', async () => {
    const client = request(ctx.url);
    const jobs = ctx.app.get<Model<Job>>(getModelToken(Job.name));
    const notifications = ctx.app.get<Model<Notification>>(
      getModelToken(Notification.name),
    );
    const registry = ctx.app.get(ProcessingHandlerRegistry);
    const events = ctx.app.get(EventPublisher) as InMemoryEventPublisher;
    const dispatch = async (type: string) => {
      const event = events.published.findLast(
        (item) => item.payload.type === type,
      )?.payload;
      if (!event) throw new Error('Evento ausente: ' + type);
      await registry.dispatch({
        eventId: randomUUID(),
        correlationId: randomUUID(),
        occurredAt: new Date().toISOString(),
        version: 1,
        type,
        payload: event.payload,
      });
    };

    const uploaded = await upload('mdl_6be1', 'remove-background').expect(202);
    const job = await jobs
      .findOne({ batchId: new Types.ObjectId(uploaded.body.batchId as string) })
      .orFail();
    expect(job.status).toBe('queued');
    inference.mockClear();
    inferenceUnavailable = true;
    try {
      await dispatch('BatchQueued');
      await dispatch('BatchQueued');
    } finally {
      inferenceUnavailable = false;
    }
    expect(inference).toHaveBeenCalledTimes(4);
    const listing = await client
      .get('/api/images/jobs')
      .auth(token, { type: 'bearer' })
      .expect(200);
    expect(listing.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          jobId: job.jobId,
          status: 'failed',
          stage: 'inference',
          failureCode: 'SERVICE_UNAVAILABLE',
          retryCount: 3,
        }),
      ]),
    );
    expect(
      await notifications.countDocuments({
        jobId: job.jobId,
        kind: 'processing.failed',
      }),
    ).toBe(1);

    const retry = await client
      .post('/api/images/jobs/' + job.jobId + '/retry')
      .auth(token, { type: 'bearer' })
      .expect(202);
    await dispatch('processing.requested');
    await dispatch('BatchQueued');
    const recovered = await jobs.findOne({ jobId: retry.body.jobId }).orFail();
    expect(recovered).toMatchObject({
      status: 'completed',
      modelId: 'mdl_6be1',
      effects: ['remove-background'],
    });

    const fromImage = await client
      .post('/api/images/' + job.imageId.toString() + '/process')
      .auth(token, { type: 'bearer' })
      .send({})
      .expect(202);
    expect(fromImage.body.jobId).not.toBe(retry.body.jobId);
    await dispatch('processing.requested');
    await dispatch('BatchQueued');
    expect(await jobs.findOne({ jobId: fromImage.body.jobId })).toMatchObject({
      status: 'completed',
      modelId: 'mdl_6be1',
      effects: ['remove-background'],
    });
  }, 30_000);

  it('recupera falhas de envios anteriores sem duplicar o job', async () => {
    const client = request(ctx.url);
    const jobs = ctx.app.get<Model<Job>>(getModelToken(Job.name));
    const images = ctx.app.get<Model<Image>>(getModelToken(Image.name));
    const uploaded = await upload('mdl_84f2').expect(202);
    const job = await jobs
      .findOne({ batchId: new Types.ObjectId(uploaded.body.batchId as string) })
      .orFail();
    await jobs.deleteOne({ _id: job._id });
    await images.updateOne(
      { _id: job.imageId },
      {
        $set: {
          status: ImageStatus.FAILED,
          failureCode: ImageFailureCode.PROCESSING_FAILED,
          failedAt: new Date(),
        },
      },
    );

    for (let attempt = 0; attempt < 2; attempt++) {
      const listing = await client
        .get('/api/images/jobs')
        .auth(token, { type: 'bearer' })
        .expect(200);
      expect(listing.body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            imageId: String(job.imageId),
            status: 'failed',
            stage: 'unknown',
            modelId: 'mdl_84f2',
          }),
        ]),
      );
    }
    expect(await jobs.countDocuments({ imageId: job.imageId })).toBe(1);
  });
});
