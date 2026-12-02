import { getModelToken } from '@nestjs/mongoose';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import type { AuthIntegrationApp } from '../../../test/support/auth-integration-app';
import { Batch } from '../batches/schemas/batch.schema';
import { Image, type ImageDocument } from '../images/schemas/image.schema';
import { JobStage } from './enums/job-stage.enum';
import { JobStatus } from './enums/job-status.enum';
import { Job, type JobDocument } from './schemas/job.schema';

process.env.BCRYPT_COST = '4';
process.env.AI_MODEL_CATALOGUE = JSON.stringify([
  {
    id: 'mdl_detect',
    name: 'Detector',
    provider: 'Teste',
    description: 'Detector para testes de integração',
    operation: 'detect-objects',
    endpoint: 'http://127.0.0.1:9/detect',
    parameters: {
      confidence: {
        type: 'number',
        default: 0.5,
        min: 0,
        max: 1,
        description: 'Confiança mínima',
      },
    },
  },
  {
    id: 'mdl_upscale',
    name: 'Upscaler',
    provider: 'Teste',
    description: 'Upscaler para testes de integração',
    operation: 'upscale',
    endpoint: 'http://127.0.0.1:9/upscale',
    parameters: {
      scale: {
        type: 'number',
        default: 2,
        min: 1,
        max: 4,
        description: 'Fator de escala',
      },
    },
  },
]);

const IP = '127.0.0.61';
const PASSWORD = 'Senha1234';
const OWNER_EMAIL = `${randomUUID()}@jobs-integration.test`;
const OTHER_EMAIL = `${randomUUID()}@jobs-integration.test`;
const EMAIL_FILTER = { email: /@jobs-integration\.test$/ };
const REDIS_KEYS = [
  `rl:register:ip:${IP}`,
  `login:fail:ip:${IP}`,
  `login:fail:email:${OWNER_EMAIL}`,
  `login:fail:email:${OTHER_EMAIL}`,
];

describe('Jobs Queue & Retry (US-063 / US-064 integração)', () => {
  let ctx: AuthIntegrationApp;
  let imageModel: Model<ImageDocument>;
  let jobModel: Model<JobDocument>;
  let batchModel: Model<Batch>;
  let ownerId: string;
  let otherId: string;
  let token: string;
  let otherToken: string;
  let sequence = 0;

  const auth = (value: string) => ({ Authorization: `Bearer ${value}` });

  const registerAndLogin = async (
    name: string,
    email: string,
  ): Promise<{ id: string; token: string }> => {
    const registered = await ctx.post('/api/auth/register', {
      name,
      email,
      password: PASSWORD,
    });
    expect(registered.status).toBe(201);
    const logged = await ctx.post('/api/auth/login', {
      email,
      password: PASSWORD,
    });
    expect(logged.status).toBe(200);
    return { id: registered.body.id, token: logged.body.accessToken };
  };

  const createImage = async (userId = ownerId) => {
    sequence += 1;
    const key = `images/jobs/original-${sequence}.jpg`;
    const image = await imageModel.create({
      ownerId: new Types.ObjectId(userId),
      originalName: `job-img-${sequence}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      storageKey: key,
      url: `https://cdn.test/${key}`,
    });
    return String(image._id);
  };

  beforeAll(async () => {
    const { createAuthIntegrationApp } =
      await import('../../../test/support/auth-integration-app');
    ctx = await createAuthIntegrationApp(IP);
    imageModel = ctx.app.get<Model<ImageDocument>>(getModelToken(Image.name));
    jobModel = ctx.app.get<Model<JobDocument>>(getModelToken(Job.name));
    batchModel = ctx.app.get<Model<Batch>>(getModelToken(Batch.name));
    await imageModel.init();
    await jobModel.init();
    await ctx.redis.del(...REDIS_KEYS);

    const owner = await registerAndLogin('Fotógrafo', OWNER_EMAIL);
    const other = await registerAndLogin('Outro Fotógrafo', OTHER_EMAIL);
    ownerId = owner.id;
    otherId = other.id;
    token = owner.token;
    otherToken = other.token;
  }, 45_000);

  beforeEach(async () => {
    const owners = [new Types.ObjectId(ownerId), new Types.ObjectId(otherId)];
    await jobModel.deleteMany({ ownerId: { $in: owners } });
    await imageModel.deleteMany({ ownerId: { $in: owners } });
    await batchModel.deleteMany({ ownerId: { $in: owners } });
  });

  afterAll(async () => {
    if (!ctx) return;
    const owners = [new Types.ObjectId(ownerId), new Types.ObjectId(otherId)];
    try {
      await jobModel.deleteMany({ ownerId: { $in: owners } });
      await imageModel.deleteMany({ ownerId: { $in: owners } });
      await batchModel.deleteMany({ ownerId: { $in: owners } });
      await ctx.userModel.deleteMany(EMAIL_FILTER);
      await ctx.redis.del(...REDIS_KEYS);
    } finally {
      await ctx.app.close();
    }
  });

  it('GET /api/jobs lista apenas jobs do usuário com paginação, filtros, summary e queuePosition', async () => {
    const img1 = await createImage(ownerId);
    const img2 = await createImage(ownerId);
    const otherImg = await createImage(otherId);

    // Job na fila de outro usuário criado primeiro (entra na contagem global da fila)
    await jobModel.create({
      jobId: randomUUID(),
      imageId: new Types.ObjectId(otherImg),
      ownerId: new Types.ObjectId(otherId),
      effect: 'detect-objects',
      modelId: 'mdl_detect',
      parameters: { confidence: 0.5 },
      status: JobStatus.QUEUED,
      stage: JobStage.PREPARATION,
      correlationId: randomUUID(),
      createdAt: new Date('2026-11-27T10:00:00.000Z'),
    });

    const queuedJob = await jobModel.create({
      jobId: randomUUID(),
      imageId: new Types.ObjectId(img1),
      ownerId: new Types.ObjectId(ownerId),
      effect: 'detect-objects',
      modelId: 'mdl_detect',
      parameters: { confidence: 0.8 },
      status: JobStatus.QUEUED,
      stage: JobStage.PREPARATION,
      correlationId: randomUUID(),
      createdAt: new Date('2026-11-27T10:01:00.000Z'),
    });

    const failedJob = await jobModel.create({
      jobId: randomUUID(),
      imageId: new Types.ObjectId(img2),
      ownerId: new Types.ObjectId(ownerId),
      effect: 'detect-objects',
      modelId: 'mdl_detect',
      parameters: { confidence: 0.8 },
      status: JobStatus.FAILED,
      stage: JobStage.PREPARATION,
      failureCode: 'PROVIDER_TIMEOUT',
      failureReason: 'Timeout no provedor de IA',
      correlationId: randomUUID(),
      createdAt: new Date('2026-11-27T10:02:00.000Z'),
    });

    const allRes = await request(ctx.url)
      .get('/api/jobs?page=1&limit=10')
      .set(auth(token));

    expect(allRes.status).toBe(200);
    expect(allRes.body.total).toBe(2);
    expect(allRes.body.page).toBe(1);
    expect(allRes.body.limit).toBe(10);
    expect(allRes.body.summary).toEqual({
      queued: 1,
      running: 0,
      completed: 0,
      failed: 1,
    });

    // Ordenado por createdAt desc: failedJob primeiro, queuedJob segundo
    expect(allRes.body.items[0]).toMatchObject({
      id: String(failedJob._id),
      status: JobStatus.FAILED,
      queuePosition: null,
      failureReason: 'Timeout no provedor de IA',
      suggestedAction: expect.any(String),
    });
    expect(allRes.body.items[1]).toMatchObject({
      id: String(queuedJob._id),
      status: JobStatus.QUEUED,
      queuePosition: 2,
      failureReason: null,
      suggestedAction: null,
    });

    // Filtro por status e por imageId
    const filteredRes = await request(ctx.url)
      .get(`/api/jobs?status=queued&imageId=${img1}`)
      .set(auth(token));

    expect(filteredRes.status).toBe(200);
    expect(filteredRes.body.total).toBe(1);
    expect(filteredRes.body.items[0].id).toBe(String(queuedJob._id));
  });

  it('POST /api/jobs/:id/retry cria novo registro com novos parâmetros, preserva histórico e limita a 3 tentativas', async () => {
    const imgId = await createImage(ownerId);
    const attempt1 = await jobModel.create({
      jobId: randomUUID(),
      imageId: new Types.ObjectId(imgId),
      ownerId: new Types.ObjectId(ownerId),
      effect: 'detect-objects',
      modelId: 'mdl_detect',
      parameters: { confidence: 0.5 },
      status: JobStatus.FAILED,
      stage: JobStage.PREPARATION,
      failureCode: 'PROVIDER_TIMEOUT',
      failureReason: 'Falha transitória',
      attempt: 1,
      correlationId: randomUUID(),
    });

    // Outro usuário recebe 404
    const foreignRetry = await request(ctx.url)
      .post(`/api/jobs/${String(attempt1._id)}/retry`)
      .set(auth(otherToken))
      .send({});
    expect(foreignRetry.status).toBe(404);

    // Tentativa 2 com novo efeito, modelo e parâmetros
    const retry2 = await request(ctx.url)
      .post(`/api/jobs/${String(attempt1._id)}/retry`)
      .set(auth(token))
      .send({
        effect: 'upscale',
        modelId: 'mdl_upscale',
        parameters: { scale: 2 },
      });

    expect(retry2.status).toBe(202);
    expect(retry2.body).toMatchObject({
      imageId: imgId,
      effect: 'upscale',
      modelId: 'mdl_upscale',
      parameters: { scale: 2 },
      status: JobStatus.QUEUED,
      rootJobId: String(attempt1._id),
      parentJobId: String(attempt1._id),
      attempt: 2,
    });

    // Marca tentativa 2 como FAILED para permitir tentativa 3
    await jobModel.updateOne(
      { _id: new Types.ObjectId(retry2.body.id as string) },
      { $set: { status: JobStatus.FAILED } },
    );

    const retry3 = await request(ctx.url)
      .post(`/api/jobs/${retry2.body.id as string}/retry`)
      .set(auth(token))
      .send({});
    expect(retry3.status).toBe(202);
    expect(retry3.body.attempt).toBe(3);

    // Marca tentativa 3 como FAILED e tenta a 4ª -> 422
    await jobModel.updateOne(
      { _id: new Types.ObjectId(retry3.body.id as string) },
      { $set: { status: JobStatus.FAILED } },
    );

    const retry4 = await request(ctx.url)
      .post(`/api/jobs/${retry3.body.id as string}/retry`)
      .set(auth(token))
      .send({});
    expect(retry4.status).toBe(422);

    // Histórico preserva todas as 3 tentativas
    const historyRes = await request(ctx.url)
      .get(`/api/jobs?imageId=${imgId}`)
      .set(auth(token));
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.total).toBe(3);
  });

  it('documenta GET /api/jobs e POST /api/jobs/{id}/retry no Swagger', () => {
    const spec = SwaggerModule.createDocument(
      ctx.app,
      new DocumentBuilder().build(),
    );
    expect(spec.paths['/api/jobs']?.get?.responses).toHaveProperty('200');
    expect(spec.paths['/api/jobs/{id}/retry']?.post?.responses).toHaveProperty(
      '202',
    );
    expect(spec.paths['/api/jobs/{id}/retry']?.post?.responses).toHaveProperty(
      '422',
    );
  });
});
