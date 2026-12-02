// BCRYPT_COST precisa ser definido ANTES de importar o app (o ConfigModule lê
// o ambiente na importação). Nos testes o custo é 4; em produção, 12.
process.env.BCRYPT_COST = '4';

import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';
import { EventPublisher } from '../events/event-publisher';
import { InMemoryEventPublisher } from '../events/in-memory-event-publisher';
import { Project, ProjectDocument } from './schemas/project.schema';

// US-051 A2: criação de projetos com MongoDB real e o app completo.
// Este arquivo usa o IP 127.0.0.27 (contadores só dele) e o domínio
// @projects-create.test para não interferir nas outras suítes.
const IP = '127.0.0.27';
const EMAIL = 'ana@projects-create.test';
const EMAIL_FILTER = { email: /@projects-create\.test$/ };
const PASSWORD = 'Senha1234';

describe('POST /api/projects (integração)', () => {
  let ctx: AuthIntegrationApp;
  let projectModel: Model<ProjectDocument>;
  let publisher: InMemoryEventPublisher;
  let userId: string;
  let accessToken: string;

  const auth = () => ({ Authorization: `Bearer ${accessToken}` });
  const create = (body: object) =>
    request(ctx.url).post('/api/projects').set(auth()).send(body);
  const list = () => request(ctx.url).get('/api/projects').set(auth());
  const ownProjects = () =>
    projectModel.countDocuments({ ownerId: new Types.ObjectId(userId) });

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    projectModel = ctx.app.get<Model<ProjectDocument>>(
      getModelToken(Project.name),
    );
    publisher = ctx.app.get<InMemoryEventPublisher>(EventPublisher, {
      strict: false,
    });

    await ctx.redis.del(`rl:register:ip:${IP}`, `login:fail:ip:${IP}`);
    const registered = await ctx.post('/api/auth/register', {
      name: 'Ana Silva',
      email: EMAIL,
      password: PASSWORD,
    });
    expect(registered.status).toBe(201);
    userId = registered.body.id;

    const logged = await ctx.post('/api/auth/login', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(logged.status).toBe(200);
    accessToken = logged.body.accessToken;
  });

  beforeEach(async () => {
    await projectModel.deleteMany({ ownerId: new Types.ObjectId(userId) });
    publisher.clear();
  });

  afterAll(async () => {
    if (!ctx) return;
    try {
      await projectModel?.deleteMany({
        ownerId: new Types.ObjectId(userId),
      });
      await ctx.userModel.deleteMany(EMAIL_FILTER);
      await ctx.redis.del(`rl:register:ip:${IP}`, `login:fail:ip:${IP}`);
    } finally {
      await ctx.app.close();
    }
  });

  it('cria com o owner do token, começa sem capa e aparece na listagem', async () => {
    const res = await create({
      name: '  Ensaio Editorial  ',
      description: '  Fotos de outono  ',
    });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f]{24}$/),
      name: 'Ensaio Editorial',
      description: 'Fotos de outono',
      ownerId: userId,
      coverImageId: null,
      status: 'ACTIVE',
    });
    expect(res.body.createdAt).toEqual(expect.any(String));
    expect(res.body.updatedAt).toEqual(expect.any(String));

    const listed = await list();
    expect(listed.status).toBe(200);
    expect(listed.body.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: res.body.id })]),
    );

    expect(publisher.published).toEqual([
      {
        topic: 'projects',
        payload: {
          type: 'project.created',
          projectId: res.body.id,
          ownerId: userId,
          name: 'Ensaio Editorial',
        },
      },
    ]);
  });

  it.each([
    ['ausente', {}],
    ['vazio', { name: '' }],
    ['somente espaços', { name: '   ' }],
    ['acima de 120 caracteres', { name: 'x'.repeat(121) }],
  ])('rejeita nome %s com 400', async (_label, body) => {
    const res = await create(body);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      statusCode: 400,
      errors: expect.any(Array),
    });
    expect(await ownProjects()).toBe(0);
  });

  it('permite nomes duplicados para o mesmo usuário', async () => {
    const first = await create({ name: 'Campanha' });
    const second = await create({ name: 'Campanha' });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    expect(await ownProjects()).toBe(2);
  });

  it('rejeita a tentativa de definir outro owner no payload', async () => {
    const res = await create({
      name: 'Projeto alheio',
      ownerId: new Types.ObjectId().toString(),
    });

    expect(res.status).toBe(400);
    expect(await ownProjects()).toBe(0);
  });
});
