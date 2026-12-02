process.env.BCRYPT_COST = '4';

import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { FilterQuery, Model } from 'mongoose';
import request from 'supertest';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';
import { ImageAiStatus } from './enums/image-ai-status.enum';
import { ImageStatus } from './enums/image.status.enum';
import { Image, ImageDocument } from './schemas/image.schema';

const IP = '127.0.0.49';
const OWNER_EMAIL = 'ana@images-filter.test';
const OTHER_EMAIL = 'bruno@images-filter.test';
const EMAIL_FILTER = { email: /@images-filter\.test$/ };
const PASSWORD = 'Senha1234';

interface SeedImage {
  name: string;
  sizeBytes: number;
  createdAt: string;
  status?: ImageStatus;
  aiStatus?: ImageAiStatus;
  effect?: string;
}

describe('GET /api/images com filtros e ordenação (integração)', () => {
  let ctx: AuthIntegrationApp;
  let imageModel: Model<ImageDocument>;
  let ownerId: string;
  let otherId: string;
  let ownerToken: string;
  let imageSequence = 0;

  const rateLimitKeys = () => [
    `rl:register:ip:${IP}`,
    `login:fail:ip:${IP}`,
    `login:fail:email:${OWNER_EMAIL}`,
    `login:fail:email:${OTHER_EMAIL}`,
  ];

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

  const createImage = async (owner: string, seed: SeedImage) => {
    imageSequence += 1;
    const createdAt = new Date(seed.createdAt);
    // timestamps: false preserva o createdAt informado (data de upload).
    return new imageModel({
      ownerId: new Types.ObjectId(owner),
      originalName: seed.name,
      mimeType: 'image/jpeg',
      sizeBytes: seed.sizeBytes,
      status: seed.status ?? ImageStatus.UPLOADED,
      aiStatus: seed.aiStatus ?? ImageAiStatus.NOT_REQUESTED,
      ...(seed.effect && { effect: seed.effect }),
      storageKey: `images/filter/original-${imageSequence}.jpg`,
      url: `https://cdn.test/images/filter/original-${imageSequence}.jpg`,
      createdAt,
      updatedAt: createdAt,
    }).save({ timestamps: false });
  };

  const list = (query: Record<string, string | number> = {}) =>
    request(ctx.url)
      .get('/api/images')
      .query(query)
      .set({ Authorization: `Bearer ${ownerToken}` });

  const names = (body: { items: { originalName: string }[] }) =>
    body.items.map((item) => item.originalName);

  const ownerIds = () => [
    new Types.ObjectId(ownerId),
    new Types.ObjectId(otherId),
  ];

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    imageModel = ctx.app.get<Model<ImageDocument>>(getModelToken(Image.name));
    await imageModel.init();
    await ctx.redis.del(...rateLimitKeys());

    const owner = await registerAndLogin('Ana Filtro', OWNER_EMAIL);
    const other = await registerAndLogin('Bruno Filtro', OTHER_EMAIL);
    ownerId = owner.id;
    ownerToken = owner.token;
    otherId = other.id;
  });

  beforeEach(async () => {
    await imageModel.deleteMany({ ownerId: { $in: ownerIds() } });

    await createImage(ownerId, {
      name: 'Bosque.jpg',
      sizeBytes: 3000,
      createdAt: '2026-11-02T10:00:00.000Z',
      status: ImageStatus.DONE,
      aiStatus: ImageAiStatus.DONE,
      effect: 'enhance',
    });
    await createImage(ownerId, {
      name: 'árvore.jpg',
      sizeBytes: 1000,
      createdAt: '2026-11-10T08:00:00.000Z',
      status: ImageStatus.DONE,
      aiStatus: ImageAiStatus.DONE,
    });
    await createImage(ownerId, {
      name: 'Cachoeira.jpg',
      sizeBytes: 5000,
      createdAt: '2026-11-10T23:30:00.000Z',
      status: ImageStatus.FAILED,
      aiStatus: ImageAiStatus.FAILED,
    });
    await createImage(ownerId, {
      name: 'duna.jpg',
      sizeBytes: 2000,
      createdAt: '2026-11-20T15:00:00.000Z',
      status: ImageStatus.DONE,
    });
    // Mesmo perfil de "árvore.jpg", mas de outro usuário: nunca aparece.
    await createImage(otherId, {
      name: 'alheia.jpg',
      sizeBytes: 1000,
      createdAt: '2026-11-10T08:00:00.000Z',
      status: ImageStatus.DONE,
      aiStatus: ImageAiStatus.DONE,
    });
  });

  afterAll(async () => {
    if (!ctx) return;
    try {
      await imageModel.deleteMany({ ownerId: { $in: ownerIds() } });
      await ctx.userModel.deleteMany(EMAIL_FILTER);
      await ctx.redis.del(...rateLimitKeys());
    } finally {
      await ctx.app.close();
    }
  });

  describe('filtros', () => {
    it('combina status, etapa de IA e intervalo de upload com AND e ecoa os filtros', async () => {
      const res = await list({
        status: ImageStatus.DONE,
        aiStatus: ImageAiStatus.DONE,
        uploadedFrom: '2026-11-05',
        uploadedTo: '2026-11-30',
      });

      expect(res.status).toBe(200);
      expect(names(res.body)).toEqual(['árvore.jpg']);
      expect(res.body).toMatchObject({
        page: 1,
        limit: 10,
        total: 1,
        filters: {
          status: 'DONE',
          aiStatus: 'DONE',
          uploadedFrom: '2026-11-05',
          uploadedTo: '2026-11-30',
        },
        sort: { by: 'createdAt', order: 'desc' },
      });
      expect(res.body.items[0]).toMatchObject({
        aiStatus: 'DONE',
        sizeBytes: 1000,
      });
    });

    it('filtra só pelo status do processamento', async () => {
      const res = await list({ status: ImageStatus.FAILED });

      expect(names(res.body)).toEqual(['Cachoeira.jpg']);
    });

    it('filtra pelo efeito aplicado', async () => {
      const res = await list({ effect: 'enhance' });

      expect(names(res.body)).toEqual(['Bosque.jpg']);
      expect(res.body.filters).toEqual({ effect: 'enhance' });
    });

    it('trata uploadedTo sem hora como o dia inteiro', async () => {
      const res = await list({
        uploadedFrom: '2026-11-10',
        uploadedTo: '2026-11-10',
      });

      expect(names(res.body)).toEqual(['Cachoeira.jpg', 'árvore.jpg']);
    });

    it('inclui imagens antigas sem aiStatus no filtro NOT_REQUESTED', async () => {
      const legacy = await createImage(ownerId, {
        name: 'legado.jpg',
        sizeBytes: 10,
        createdAt: '2026-10-01T00:00:00.000Z',
      });
      await imageModel.collection.updateOne(
        { _id: legacy._id },
        { $unset: { aiStatus: '' } },
      );

      const res = await list({ aiStatus: ImageAiStatus.NOT_REQUESTED });

      expect(names(res.body)).toEqual(['duna.jpg', 'legado.jpg']);
    });

    it('devolve filters vazio sem filtros ativos', async () => {
      const res = await list();

      expect(res.body.total).toBe(4);
      expect(res.body.filters).toEqual({});
    });
  });

  describe('ordenação', () => {
    it.each([
      [
        'name',
        'asc',
        ['árvore.jpg', 'Bosque.jpg', 'Cachoeira.jpg', 'duna.jpg'],
      ],
      [
        'name',
        'desc',
        ['duna.jpg', 'Cachoeira.jpg', 'Bosque.jpg', 'árvore.jpg'],
      ],
      [
        'createdAt',
        'asc',
        ['Bosque.jpg', 'árvore.jpg', 'Cachoeira.jpg', 'duna.jpg'],
      ],
      [
        'createdAt',
        'desc',
        ['duna.jpg', 'Cachoeira.jpg', 'árvore.jpg', 'Bosque.jpg'],
      ],
      [
        'size',
        'asc',
        ['árvore.jpg', 'duna.jpg', 'Bosque.jpg', 'Cachoeira.jpg'],
      ],
      [
        'size',
        'desc',
        ['Cachoeira.jpg', 'Bosque.jpg', 'duna.jpg', 'árvore.jpg'],
      ],
    ])('ordena por %s %s', async (sortBy, order, expected) => {
      const res = await list({ sortBy, order });

      expect(res.status).toBe(200);
      expect(names(res.body)).toEqual(expected);
      expect(res.body.sort).toEqual({ by: sortBy, order });
    });

    it('ordena por nome ignorando caixa e acento', async () => {
      const res = await list({ sortBy: 'name', order: 'asc', limit: 2 });

      expect(names(res.body)).toEqual(['árvore.jpg', 'Bosque.jpg']);
    });

    it('pagina sem repetir itens quando o valor de ordenação empata', async () => {
      for (let i = 0; i < 4; i += 1) {
        await createImage(ownerId, {
          name: `empate-${i}.jpg`,
          sizeBytes: 4000,
          createdAt: '2026-11-15T00:00:00.000Z',
        });
      }

      const seen: string[] = [];
      for (let page = 1; page <= 4; page += 1) {
        const res = await list({
          sortBy: 'size',
          order: 'asc',
          limit: 2,
          page,
        });
        seen.push(...names(res.body));
      }

      expect(seen).toHaveLength(8);
      expect(new Set(seen).size).toBe(8);
    });
  });

  describe('validação', () => {
    it('exige token JWT para listar', async () => {
      const res = await request(ctx.url).get('/api/images').query({ limit: 5 });

      expect(res.status).toBe(401);
    });

    it.each([
      ['sortBy', { sortBy: 'owner' }],
      ['order', { order: 'up' }],
      ['aiStatus', { aiStatus: 'RUNNING' }],
      ['uploadedFrom', { uploadedFrom: '10/11/2026' }],
      ['effect', { effect: 'unknown' }],
      ['limit', { limit: '101' }],
      ['projectId', { projectId: 'invalido' }],
    ])(
      'rejeita %s inválido com o erro de validação padrão',
      async (field, query) => {
        const res = await list(query);

        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Validation failed');
        expect(res.body.errors).toEqual(
          expect.arrayContaining([expect.objectContaining({ field })]),
        );
      },
    );

    it('informa os campos de ordenação aceitos', async () => {
      const res = await list({ sortBy: 'owner' });

      expect(res.body.errors).toEqual([
        {
          field: 'sortBy',
          reason: 'sortBy deve ser um destes valores: name, createdAt, size',
        },
      ]);
    });

    it('rejeita intervalo com fim anterior ao início', async () => {
      const res = await list({
        uploadedFrom: '2026-11-10',
        uploadedTo: '2026-11-01',
      });

      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([
        {
          field: 'uploadedTo',
          reason: 'uploadedTo não pode ser anterior a uploadedFrom',
        },
      ]);
    });
  });

  describe('índices', () => {
    const owner = () => new Types.ObjectId(ownerId);

    // Sem hint: comprova que o planejador escolhe um índice por conta própria.
    const winningPlan = async (
      filter: FilterQuery<ImageDocument>,
      sort: Record<string, 1 | -1>,
    ) => {
      // Coleção nativa: o mesmo filtro que o service monta, sem casts do Mongoose.
      const explained = await imageModel.collection
        .find({ deleted: false, ownerId: owner(), ...filter })
        .sort(sort)
        .explain('queryPlanner');
      return JSON.stringify(explained.queryPlanner.winningPlan);
    };

    it.each([
      [
        'status + data de upload',
        {
          status: ImageStatus.DONE,
          createdAt: { $gte: new Date('2026-11-01') },
        },
        { createdAt: -1, _id: -1 },
        'ownerId_1_deleted_1_status_1_createdAt_-1__id_-1',
      ],
      [
        'etapa de IA',
        { aiStatus: ImageAiStatus.DONE },
        { createdAt: -1, _id: -1 },
        'ownerId_1_deleted_1_aiStatus_1_createdAt_-1__id_-1',
      ],
      [
        'ordenação por tamanho',
        {},
        { sizeBytes: 1, _id: 1 },
        'ownerId_1_deleted_1_sizeBytes_1__id_1',
      ],
      [
        'ordenação por nome',
        {},
        { searchName: 1, _id: 1 },
        'ownerId_1_deleted_1_searchName_1__id_1',
      ],
      [
        'status + ordenação por nome',
        { status: ImageStatus.DONE },
        { searchName: 1, _id: 1 },
        'ownerId_1_deleted_1_status_1_searchName_1__id_1',
      ],
      [
        'etapa de IA + ordenação por tamanho',
        { aiStatus: ImageAiStatus.DONE },
        { sizeBytes: 1, _id: 1 },
        'ownerId_1_deleted_1_aiStatus_1_sizeBytes_1__id_1',
      ],
      [
        'intervalo de upload + ordenação por nome',
        { createdAt: { $gte: new Date('2026-11-01') } },
        { searchName: 1, _id: 1 },
        'ownerId_1_deleted_1_searchName_1__id_1',
      ],
      [
        'projeto + ordenação por tamanho',
        { projectId: new Types.ObjectId() },
        { sizeBytes: 1, _id: 1 },
        'ownerId_1_deleted_1_projectId_1_sizeBytes_1__id_1',
      ],
    ] as const)(
      'usa índice para filtrar e ordenar por %s',
      async (_, filter, sort, indexName) => {
        const plan = await winningPlan(filter, sort);

        expect(plan).not.toContain('COLLSCAN');
        // A ordem vem do índice: sem ordenação em memória.
        expect(plan).not.toContain('"stage":"SORT"');
        expect(plan).toContain(indexName);
      },
    );
  });
});
