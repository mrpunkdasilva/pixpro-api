import { getModelToken } from '@nestjs/mongoose';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import type { AuthIntegrationApp } from '../../../test/support/auth-integration-app';
import { Batch } from '../batches/schemas/batch.schema';
import { ImageAiStatus } from '../images/enums/image-ai-status.enum';
import { ImageStatus } from '../images/enums/image.status.enum';
import { Image, type ImageDocument } from '../images/schemas/image.schema';
import { Project } from '../projects/schemas/project.schema';
import { Job, type JobDocument } from '../processing/schemas/job.schema';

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
]);

const IP = '127.0.0.60';
const PASSWORD = 'Senha1234';
const OWNER_EMAIL = `${randomUUID()}@image-process.test`;
const OTHER_EMAIL = `${randomUUID()}@image-process.test`;
const EMAIL_FILTER = { email: /@image-process\.test$/ };
const REDIS_KEYS = [
  `rl:register:ip:${IP}`,
  `login:fail:ip:${IP}`,
  `login:fail:email:${OWNER_EMAIL}`,
  `login:fail:email:${OTHER_EMAIL}`,
];

describe('POST /api/images/:id/process (integração)', () => {
  let ctx: AuthIntegrationApp;
  let imageModel: Model<ImageDocument>;
  let jobModel: Model<JobDocument>;
  let projectModel: Model<Project>;
  let batchModel: Model<Batch>;
  let ownerId: string;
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

  const createImage = async (projectId?: Types.ObjectId) => {
    sequence += 1;
    const key = `images/process/original-${sequence}.jpg`;
    const image = await imageModel.create({
      ownerId: new Types.ObjectId(ownerId),
      originalName: `process-${sequence}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      storageKey: key,
      url: `https://cdn.test/${key}`,
      ...(projectId ? { projectId } : {}),
    });
    return String(image._id);
  };

  const processImage = (imageId: string, body: object, value = token) =>
    ctx.post(`/api/images/${imageId}/process`).set(auth(value)).send(body);

  const reprocessImage = (imageId: string, body: object, value = token) =>
    ctx.post(`/api/images/${imageId}/reprocess`).set(auth(value)).send(body);

  it('expõe a falha ao proprietário e enfileira apenas um retry com a configuração original', async () => {
    const imageId = await createImage();
    const started = await processImage(imageId, { effect: 'detect-objects' });
    expect(started.status).toBe(202);
    const jobId = started.body.jobId as string;
    await jobModel.updateOne(
      { jobId },
      {
        $set: {
          status: 'failed',
          stage: 'inference',
          failureCode: 'PROVIDER_TIMEOUT',
          failureMessage: 'O provedor excedeu o tempo limite.',
          retryCount: 3,
          failedAt: new Date(),
        },
      },
    );

    const path = `/api/images/jobs/${jobId}`;
    const client = request(ctx.app.getHttpServer());
    await client.get(path).set(auth(otherToken)).expect(404);
    await client.post(`${path}/retry`).set(auth(otherToken)).expect(404);
    const failure = await client.get(path).set(auth(token)).expect(200);
    expect(failure.body).toMatchObject({
      jobId,
      status: 'failed',
      stage: 'inference',
      failureCode: 'PROVIDER_TIMEOUT',
      failureMessage: expect.any(String),
      retryCount: 3,
    });

    const ownerJobs = await client
      .get('/api/images/jobs')
      .set(auth(token))
      .expect(200);
    expect(ownerJobs.body).toEqual([failure.body]);
    const otherJobs = await client
      .get('/api/images/jobs')
      .set(auth(otherToken))
      .expect(200);
    expect(otherJobs.body).toEqual([]);

    const retry = await client
      .post(`${path}/retry`)
      .set(auth(token))
      .expect(202);
    const duplicate = await client
      .post(`${path}/retry`)
      .set(auth(token))
      .expect(202);
    expect(retry.body).toMatchObject({
      imageId,
      effect: 'detect-objects',
      status: 'queued',
      modelId: started.body.modelId,
      parameters: started.body.parameters,
    });
    expect(retry.body.jobId).not.toBe(jobId);
    expect(duplicate.body.jobId).toBe(retry.body.jobId);
    const original = await client.get(path).set(auth(token)).expect(200);
    expect(original.body).toEqual({
      ...failure.body,
      retryJobId: retry.body.jobId,
    });
  });

  beforeAll(async () => {
    const { createAuthIntegrationApp } =
      await import('../../../test/support/auth-integration-app');
    ctx = await createAuthIntegrationApp(IP);
    imageModel = ctx.app.get<Model<ImageDocument>>(getModelToken(Image.name));
    jobModel = ctx.app.get<Model<JobDocument>>(getModelToken(Job.name));
    projectModel = ctx.app.get<Model<Project>>(getModelToken(Project.name));
    batchModel = ctx.app.get<Model<Batch>>(getModelToken(Batch.name));
    await imageModel.init();
    await jobModel.init();
    await ctx.redis.del(...REDIS_KEYS);

    const owner = await registerAndLogin('Dono', OWNER_EMAIL);
    const other = await registerAndLogin('Outro usuário', OTHER_EMAIL);
    ownerId = owner.id;
    token = owner.token;
    otherToken = other.token;
  }, 45_000);

  beforeEach(async () => {
    await jobModel.deleteMany({ ownerId: new Types.ObjectId(ownerId) });
    await imageModel.deleteMany({ ownerId: new Types.ObjectId(ownerId) });
    await batchModel.deleteMany({ ownerId: new Types.ObjectId(ownerId) });
  });

  afterAll(async () => {
    if (!ctx) return;
    try {
      await jobModel.deleteMany({ ownerId: new Types.ObjectId(ownerId) });
      await imageModel.deleteMany({ ownerId: new Types.ObjectId(ownerId) });
      await batchModel.deleteMany({ ownerId: new Types.ObjectId(ownerId) });
      await projectModel.deleteMany({ ownerId: new Types.ObjectId(ownerId) });
      await ctx.userModel.deleteMany(EMAIL_FILTER);
      await ctx.redis.del(...REDIS_KEYS);
    } finally {
      await ctx.app.close();
    }
  });

  it('retorna 202 com o job persistido como queued sem alterar a imagem', async () => {
    const imageId = await createImage();

    const res = await processImage(imageId, {
      effect: 'detect-objects',
      parameters: { confidence: 0.8 },
    });

    expect(res.status).toBe(202);
    expect(Object.keys(res.body).sort()).toEqual(
      [
        'id',
        'jobId',
        'imageId',
        'effect',
        'modelId',
        'status',
        'stage',
        'parameters',
        'effectiveAiConfig',
        'correlationId',
        'duplicate',
        'progress',
        'attempt',
        'createdAt',
      ].sort(),
    );
    expect(res.body).toMatchObject({
      jobId: expect.any(String),
      imageId,
      effect: 'detect-objects',
      modelId: 'mdl_detect',
      status: 'queued',
      stage: 'preparation',
      parameters: { confidence: 0.8 },
      duplicate: false,
      progress: 0,
      attempt: 1,
    });

    const job = await jobModel.findById(res.body.id);
    expect(job).toMatchObject({
      jobId: res.body.jobId,
      imageId: new Types.ObjectId(imageId),
      status: 'queued',
      stage: 'preparation',
      modelId: 'mdl_detect',
      parameters: { confidence: 0.8 },
      progress: 0,
      attempt: 1,
    });
    const image = await imageModel.findById(imageId);
    expect(image).toMatchObject({
      status: ImageStatus.UPLOADED,
      aiStatus: ImageAiStatus.NOT_REQUESTED,
    });
  });

  it('devolve o mesmo job em requisições repetidas e concorrentes', async () => {
    const imageId = await createImage();
    const body = { effect: 'detect-objects' };

    const first = await processImage(imageId, body);
    const second = await processImage(imageId, { effect: 'upscale' });

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.jobId).toBe(first.body.jobId);
    expect(second.body.duplicate).toBe(true);
    expect(
      await jobModel.countDocuments({ imageId: new Types.ObjectId(imageId) }),
    ).toBe(1);

    const concurrentImageId = await createImage();
    const concurrent = await Promise.all([
      processImage(concurrentImageId, body),
      processImage(concurrentImageId, body),
    ]);
    expect(concurrent.map((res) => res.status)).toEqual([202, 202]);
    expect(concurrent[0].body.jobId).toBe(concurrent[1].body.jobId);
    expect(
      await jobModel.countDocuments({
        imageId: new Types.ObjectId(concurrentImageId),
      }),
    ).toBe(1);
  });

  it('mantém o reprocess legado e usa JobsService.start quando modelId é enviado', async () => {
    const imageId = await createImage();
    const body = {
      effect: 'detect-objects',
      modelId: 'mdl_detect',
      parameters: { confidence: 0.8 },
    };
    const reprocess = (payload: object) => reprocessImage(imageId, payload);

    const first = await reprocess(body);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      status: 'queued',
      modelId: 'mdl_detect',
      parameters: { confidence: 0.8 },
      duplicate: false,
      progress: 0,
      attempt: 1,
    });

    const second = await reprocess(body);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.duplicate).toBe(true);
    expect(
      await jobModel.countDocuments({ imageId: new Types.ObjectId(imageId) }),
    ).toBe(1);
  });

  it('exerce o caminho legado sem modelId e marca a imagem como PROCESSING', async () => {
    const imageId = await createImage();

    const res = await reprocessImage(imageId, { effect: 'enhance' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'PROCESSING',
      effect: 'enhance',
    });
    expect(res.body).not.toHaveProperty('duplicate');
    expect(await imageModel.findById(imageId)).toMatchObject({
      status: ImageStatus.PROCESSING,
      effect: 'enhance',
    });
    expect(
      await jobModel.countDocuments({ imageId: new Types.ObjectId(imageId) }),
    ).toBe(0);
  });

  it('retorna 409 para imagem EXPIRED no reprocess legado e com modelId', async () => {
    const legacyId = await createImage();
    await imageModel.updateOne(
      { _id: new Types.ObjectId(legacyId) },
      { $set: { status: ImageStatus.EXPIRED } },
    );
    const legacy = await reprocessImage(legacyId, { effect: 'enhance' });
    expect(legacy.status).toBe(409);

    const jobImageId = await createImage();
    await imageModel.updateOne(
      { _id: new Types.ObjectId(jobImageId) },
      { $set: { status: ImageStatus.EXPIRED } },
    );
    const withModel = await reprocessImage(jobImageId, {
      effect: 'detect-objects',
      modelId: 'mdl_detect',
    });
    expect(withModel.status).toBe(409);
    expect(
      await jobModel.countDocuments({
        imageId: {
          $in: [new Types.ObjectId(legacyId), new Types.ObjectId(jobImageId)],
        },
      }),
    ).toBe(0);
  });

  it('rejeita modelId vazio ou somente espaços no reprocess', async () => {
    const imageId = await createImage();

    expect((await reprocessImage(imageId, { modelId: '' })).status).toBe(400);
    expect((await reprocessImage(imageId, { modelId: '   ' })).status).toBe(
      400,
    );
    expect(await imageModel.findById(imageId)).toMatchObject({
      status: ImageStatus.UPLOADED,
    });
    expect(
      await jobModel.countDocuments({ imageId: new Types.ObjectId(imageId) }),
    ).toBe(0);
  });

  it('faz trim do modelId ao delegar para JobsService', async () => {
    const imageId = await createImage();

    const res = await reprocessImage(imageId, {
      effect: 'detect-objects',
      modelId: '  mdl_detect  ',
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ modelId: 'mdl_detect' });
  });

  it('documenta 409 no process e as duas respostas 200 do reprocess', () => {
    const spec = SwaggerModule.createDocument(
      ctx.app,
      new DocumentBuilder().build(),
    );
    const process409 =
      spec.paths['/api/images/{id}/process']?.post?.responses?.['409'];
    expect(process409).toHaveProperty(
      'description',
      expect.stringContaining('Original indisponível'),
    );
    expect(process409).toHaveProperty(
      'description',
      expect.stringContaining('202'),
    );
    expect(process409).toHaveProperty(
      'description',
      expect.stringContaining('duplicate: true'),
    );
    expect(process409).toHaveProperty(
      'description',
      expect.stringContaining('não 409'),
    );

    expect(
      spec.paths['/api/images/{id}/reprocess']?.post?.responses,
    ).toHaveProperty('409');
    expect(
      spec.paths['/api/images/{id}/reprocess']?.post?.responses,
    ).toHaveProperty(
      '200.content.application/json.schema.oneOf',
      expect.arrayContaining([
        expect.objectContaining({
          $ref: '#/components/schemas/JobResponseDto',
        }),
        expect.objectContaining({
          type: 'object',
          properties: expect.objectContaining({ status: expect.any(Object) }),
        }),
      ]),
    );
  });

  it('retorna 404 para imagem de outro usuário', async () => {
    const imageId = await createImage();

    const res = await processImage(
      imageId,
      { effect: 'detect-objects' },
      otherToken,
    );

    expect(res.status).toBe(404);
    expect(
      await jobModel.countDocuments({ imageId: new Types.ObjectId(imageId) }),
    ).toBe(0);
  });

  it('usa modelo e parâmetros configurados no projeto', async () => {
    const project = await ctx
      .post('/api/projects')
      .set(auth(token))
      .send({ name: 'Projeto com IA configurada' });
    expect(project.status).toBe(201);
    const projectId = project.body.id as string;

    const config = await request(ctx.url)
      .patch(`/api/projects/${projectId}/ai-config`)
      .set(auth(token))
      .send({ modelId: 'mdl_detect', parameters: { confidence: 0.8 } });
    expect(config.status).toBe(200);

    const imageId = await createImage(new Types.ObjectId(projectId));
    const res = await processImage(imageId, { effect: 'detect-objects' });

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      modelId: 'mdl_detect',
      parameters: { confidence: 0.8 },
      effectiveAiConfig: {
        modelId: 'mdl_detect',
        parameters: { confidence: 0.8 },
        sources: { parameters: { confidence: 'project' } },
      },
    });
  });
});
