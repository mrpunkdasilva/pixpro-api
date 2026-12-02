process.env.BCRYPT_COST = '4';

import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';
import { Image, ImageDocument } from './schemas/image.schema';

const IP = '127.0.0.31';
const OWNER_EMAIL = 'ana@images-search.test';
const OTHER_EMAIL = 'bruno@images-search.test';
const EMAIL_FILTER = { email: /@images-search\.test$/ };
const PASSWORD = 'Senha1234';

describe('GET /api/images/search (integração)', () => {
  let ctx: AuthIntegrationApp;
  let imageModel: Model<ImageDocument>;
  let ownerId: string;
  let otherId: string;
  let ownerToken: string;
  let otherToken: string;
  let imageSequence = 0;

  const auth = (token = ownerToken) => ({
    Authorization: `Bearer ${token}`,
  });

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

  const createImage = async (owner: string, originalName: string) => {
    imageSequence += 1;
    return new imageModel({
      ownerId: new Types.ObjectId(owner),
      originalName,
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      storageKey: `images/search/original-${imageSequence}.jpg`,
      url: `https://cdn.test/images/search/original-${imageSequence}.jpg`,
    }).save();
  };

  const ownerIds = () => [
    new Types.ObjectId(ownerId),
    new Types.ObjectId(otherId),
  ];

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    imageModel = ctx.app.get<Model<ImageDocument>>(getModelToken(Image.name));
    await imageModel.init();

    await ctx.redis.del(
      `rl:register:ip:${IP}`,
      `login:fail:ip:${IP}`,
      `login:fail:email:${OWNER_EMAIL}`,
      `login:fail:email:${OTHER_EMAIL}`,
    );

    const owner = await registerAndLogin('Ana Silva', OWNER_EMAIL);
    const other = await registerAndLogin('Bruno Souza', OTHER_EMAIL);
    ownerId = owner.id;
    ownerToken = owner.token;
    otherId = other.id;
    otherToken = other.token;
  });

  beforeEach(async () => {
    await imageModel.deleteMany({ ownerId: { $in: ownerIds() } });
  });

  afterAll(async () => {
    if (!ctx) return;
    try {
      await imageModel.deleteMany({ ownerId: { $in: ownerIds() } });
      await ctx.userModel.deleteMany(EMAIL_FILTER);
      await ctx.redis.del(
        `rl:register:ip:${IP}`,
        `login:fail:ip:${IP}`,
        `login:fail:email:${OWNER_EMAIL}`,
        `login:fail:email:${OTHER_EMAIL}`,
      );
    } finally {
      await ctx.app.close();
    }
  });

  it('busca por prefixo ignorando caixa e acento, sem expor imagens de outro usuário', async () => {
    await createImage(ownerId, 'Outono dourado.jpg');
    await createImage(ownerId, 'OUTONO-azul.JPG');
    await createImage(ownerId, 'Ação de verão.jpg');
    await createImage(otherId, 'outono alheio.jpg');

    const res = await request(ctx.url)
      .get('/api/images/search')
      .query({ q: 'OUTONO' })
      .set(auth());

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 1, limit: 10, total: 2 });
    expect(
      res.body.items.map((item: { originalName: string }) => item.originalName),
    ).toEqual(['Outono dourado.jpg', 'OUTONO-azul.JPG']);
    expect(res.body.items[0]).not.toHaveProperty('searchName');

    const accented = await request(ctx.url)
      .get('/api/images/search')
      .query({ q: 'AÇÃO' })
      .set(auth(otherToken));

    expect(accented.status).toBe(200);
    expect(accented.body.total).toBe(0);
  });

  it('retorna a página solicitada dentro do envelope compartilhado', async () => {
    await createImage(ownerId, 'foto-0.jpg');
    await createImage(ownerId, 'foto-1.jpg');
    await createImage(ownerId, 'foto-2.jpg');

    const res = await request(ctx.url)
      .get('/api/images/search')
      .query({ q: 'foto', page: 2, limit: 2 })
      .set(auth());

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 2, limit: 2, total: 3 });
    expect(
      res.body.items.map((item: { originalName: string }) => item.originalName),
    ).toEqual(['foto-2.jpg']);
  });

  it.each([
    ['vazio', ''],
    ['somente espaços', '   '],
  ])('rejeita termo %s com erro de validação 400', async (_, q) => {
    const res = await request(ctx.url)
      .get('/api/images/search')
      .query({ q })
      .set(auth());

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Validation failed');
    expect(res.body.errors).toEqual(
      expect.arrayContaining([{ field: 'q', reason: 'q é obrigatório' }]),
    );
  });

  it('usa o índice composto para o prefixo da busca', async () => {
    await createImage(ownerId, 'indexada.jpg');

    const explained = await imageModel.collection
      .find({
        ownerId: new Types.ObjectId(ownerId),
        deleted: false,
        searchName: { $regex: /^indexada/ },
      })
      .hint({ ownerId: 1, deleted: 1, searchName: 1, _id: 1 })
      .explain('executionStats');

    const plan = JSON.stringify(explained);
    expect(plan).not.toContain('COLLSCAN');
    expect(plan).toContain('searchName_1');
  });
});
