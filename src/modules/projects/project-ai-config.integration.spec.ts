import { getModelToken } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import type { Model } from 'mongoose';
import { Types } from 'mongoose';
import request from 'supertest';
import sharp from 'sharp';
import type { AuthIntegrationApp } from '../../../test/support/auth-integration-app';
import { Batch, type BatchDocument } from '../batches/schemas/batch.schema';
import { Image, type ImageDocument } from '../images/schemas/image.schema';
import { Role } from '../users/enums/role.enum';
import { Project, type ProjectDocument } from './schemas/project.schema';
import { STORAGE_PROVIDER } from '../storage/storage.tokens';
import type { StorageProvider } from '../storage/storage-provider.interface';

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

describe('Configuração de IA do projeto (integração)', () => {
  const ip = '127.0.0.61';
  const ownerEmail = `${randomUUID()}@project-ai-config.test`;
  const otherEmail = `${randomUUID()}@project-ai-config.test`;
  const password = 'Senha1234';
  const redisKeys = [
    `rl:register:ip:${ip}`,
    `login:fail:ip:${ip}`,
    `login:fail:email:${ownerEmail}`,
    `login:fail:email:${otherEmail}`,
  ];
  let ctx: AuthIntegrationApp;
  let ownerId: Types.ObjectId;
  let otherId: Types.ObjectId;
  let ownerToken: string;
  let otherToken: string;
  let adminToken: string;
  let projectId: string;
  let png: Buffer;

  const registerAndLogin = async (email: string) => {
    const created = await ctx
      .post('/api/auth/register', {
        name: `Usuário ${email.split('@')[0]}`,
        email,
        password,
      })
      .expect(201);
    const logged = await ctx
      .post('/api/auth/login', { email, password })
      .expect(200);
    return {
      id: new Types.ObjectId(created.body.id as string),
      token: logged.body.accessToken as string,
    };
  };

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    process.env.BCRYPT_COST = '4';
    process.env.AI_MODEL_CATALOGUE = JSON.stringify([
      {
        id: 'mdl_detect',
        name: 'Detector',
        provider: 'Teste',
        description: 'Detecção local',
        endpoint: 'https://ai.example.test/detect',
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
        name: 'Ampliação',
        provider: 'Teste',
        description: 'Ampliação local',
        operation: 'upscale',
        endpoint: 'https://ai.example.test/upscale',
        parameters: {
          scale: {
            type: 'select',
            default: 2,
            enum: [2, 4],
            description: 'Fator de ampliação',
          },
        },
      },
    ]);
    const { createAuthIntegrationApp } =
      await import('../../../test/support/auth-integration-app');
    ctx = await createAuthIntegrationApp(ip);
    await ctx.redis.del(...redisKeys);
    const owner = await registerAndLogin(ownerEmail);
    const other = await registerAndLogin(otherEmail);
    ownerId = owner.id;
    ownerToken = owner.token;
    otherId = other.id;
    otherToken = other.token;
    const project = await request(ctx.url)
      .post('/api/projects')
      .set(auth(ownerToken))
      .send({ name: 'Projeto com configuração de IA' })
      .expect(201);
    projectId = project.body.id as string;
    png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: 'red' },
    })
      .png()
      .toBuffer();
  }, 45_000);

  afterAll(async () => {
    if (!ctx) return;
    try {
      const imageModel = ctx.app.get<Model<ImageDocument>>(
        getModelToken(Image.name),
      );
      const batchModel = ctx.app.get<Model<BatchDocument>>(
        getModelToken(Batch.name),
      );
      const storage = ctx.app.get<StorageProvider>(STORAGE_PROVIDER);
      const ids = [ownerId, otherId];
      for (const image of await imageModel.find({ ownerId: { $in: ids } })) {
        await storage.delete(image.storageKey);
        if (image.processedKey) await storage.delete(image.processedKey);
      }
      await imageModel.deleteMany({ ownerId: { $in: ids } });
      await batchModel.deleteMany({ ownerId: { $in: ids } });
      await ctx.app
        .get<Model<ProjectDocument>>(getModelToken(Project.name))
        .deleteMany({ ownerId: { $in: ids } });
      await ctx.userModel.deleteMany({
        email: { $in: [ownerEmail, otherEmail] },
      });
      await ctx.redis.del(...redisKeys);
    } finally {
      await ctx.app.close();
    }
  });

  it('lê os defaults do catálogo e esconde a configuração de outro usuário', async () => {
    const response = await request(ctx.url)
      .get(`/api/projects/${projectId}/ai-config`)
      .set(auth(ownerToken))
      .expect(200);

    expect(response.body).toMatchObject({
      projectId,
      modelId: null,
      overrides: {},
      defaults: { confidence: 0.5 },
      effective: {
        modelId: 'mdl_detect',
        name: 'Detector',
        provider: 'Teste',
        operation: 'detect-objects',
        parameters: { confidence: 0.5 },
        sources: {
          modelId: 'catalogue',
          parameters: { confidence: 'catalogue' },
        },
      },
    });
    expect(response.body.effective.resolvedAt).toEqual(expect.any(String));
    await request(ctx.url)
      .get(`/api/projects/${projectId}/ai-config`)
      .set(auth(otherToken))
      .expect(404);
  });

  it('valida sem persistir e nomeia cada parâmetro inválido', async () => {
    const invalid = await request(ctx.url)
      .post(`/api/projects/${projectId}/ai-config/validate`)
      .set(auth(ownerToken))
      .send({ parameters: { confidence: 2, unknown: 1 } })
      .expect(400);

    expect(invalid.body).toMatchObject({
      statusCode: 400,
      message: 'Configuração de IA inválida.',
      errors: [
        {
          field: 'parameters.confidence',
          reason: 'Deve ser menor ou igual a 1.',
        },
        {
          field: 'parameters.unknown',
          reason: expect.stringContaining('Parâmetro desconhecido'),
        },
      ],
    });

    const unknownModel = await request(ctx.url)
      .post(`/api/projects/${projectId}/ai-config/validate`)
      .set(auth(ownerToken))
      .send({ modelId: 'mdl_inexistente' })
      .expect(400);
    expect(unknownModel.body.errors).toEqual([
      { field: 'modelId', reason: 'Modelo de IA desconhecido.' },
    ]);

    const stored = await request(ctx.url)
      .get(`/api/projects/${projectId}/ai-config`)
      .set(auth(ownerToken))
      .expect(200);
    expect(stored.body.modelId).toBeNull();
  });

  it('salva, relê e limita a edição ao proprietário', async () => {
    await request(ctx.url)
      .patch(`/api/projects/${projectId}/ai-config`)
      .set(auth(otherToken))
      .send({ parameters: { confidence: 0.2 } })
      .expect(403);

    await ctx.userModel.updateOne(
      { email: otherEmail },
      { $set: { roles: [Role.ADMIN] } },
    );
    const admin = await ctx
      .post('/api/auth/login', { email: otherEmail, password })
      .expect(200);
    adminToken = admin.body.accessToken as string;

    await request(ctx.url)
      .patch(`/api/projects/${projectId}/ai-config`)
      .set(auth(adminToken))
      .send({ parameters: { confidence: 0.2 } })
      .expect(403);

    const readable = await request(ctx.url)
      .get(`/api/projects/${projectId}/ai-config`)
      .set(auth(adminToken))
      .expect(200);
    expect(readable.body.projectId).toBe(projectId);

    const updated = await request(ctx.url)
      .patch(`/api/projects/${projectId}/ai-config`)
      .set(auth(ownerToken))
      .send({ modelId: 'mdl_detect', parameters: { confidence: 0.8 } })
      .expect(200);

    expect(updated.body).toMatchObject({
      projectId,
      modelId: 'mdl_detect',
      overrides: { confidence: 0.8 },
      defaults: { confidence: 0.5 },
      effective: {
        modelId: 'mdl_detect',
        parameters: { confidence: 0.8 },
        sources: {
          modelId: 'project',
          parameters: { confidence: 'project' },
        },
      },
    });

    const reread = await request(ctx.url)
      .get(`/api/projects/${projectId}/ai-config`)
      .set(auth(ownerToken))
      .expect(200);
    expect(reread.body).toMatchObject({
      projectId,
      modelId: 'mdl_detect',
      overrides: { confidence: 0.8 },
      effective: {
        parameters: { confidence: 0.8 },
        sources: { modelId: 'project' },
      },
    });
  });

  it('usa a configuração salva no lote e expõe effectiveAiConfig no detalhe', async () => {
    const created = await request(ctx.url)
      .post(`/api/projects/${projectId}/batches`)
      .set(auth(ownerToken))
      .field('effects', 'enhance')
      .attach('files', png, {
        filename: 'configurado.png',
        contentType: 'image/png',
      })
      .expect(202);

    const detail = await request(ctx.url)
      .get(`/api/batches/${created.body.batchId}`)
      .set(auth(ownerToken))
      .expect(200);

    expect(detail.body).toMatchObject({
      modelId: 'mdl_detect',
      effectiveAiConfig: {
        modelId: 'mdl_detect',
        name: 'Detector',
        provider: 'Teste',
        operation: 'detect-objects',
        parameters: { confidence: 0.8 },
        sources: {
          modelId: 'project',
          parameters: { confidence: 'project' },
        },
      },
    });
    expect(detail.body.effectiveAiConfig.resolvedAt).toEqual(
      expect.any(String),
    );
  });

  it('limpa o override com null e mapa vazio', async () => {
    const cleared = await request(ctx.url)
      .patch(`/api/projects/${projectId}/ai-config`)
      .set(auth(ownerToken))
      .send({ modelId: null, parameters: {} })
      .expect(200);

    expect(cleared.body.modelId).toBeNull();
    expect(cleared.body.overrides).toEqual({});
    expect(cleared.body.effective.parameters).toEqual({ confidence: 0.5 });
    expect(cleared.body.effective.sources.modelId).toBe('catalogue');
  });

  it('remove espaços do modelId e rejeita valor em branco', async () => {
    const trimmed = await request(ctx.url)
      .patch(`/api/projects/${projectId}/ai-config`)
      .set(auth(ownerToken))
      .send({ modelId: '  mdl_detect  ' })
      .expect(200);
    expect(trimmed.body.modelId).toBe('mdl_detect');

    const blank = await request(ctx.url)
      .patch(`/api/projects/${projectId}/ai-config`)
      .set(auth(ownerToken))
      .send({ modelId: '   ' })
      .expect(400);
    expect(blank.body).toMatchObject({ statusCode: 400 });
  });
});
