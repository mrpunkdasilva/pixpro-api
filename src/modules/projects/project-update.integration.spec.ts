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

const IP = '127.0.0.28';
const OWNER_EMAIL = 'ana@projects-update.test';
const OTHER_EMAIL = 'bruno@projects-update.test';
const EMAIL_FILTER = { email: /@projects-update\.test$/ };
const PASSWORD = 'Senha1234';

describe('PATCH /api/projects/:id (integração)', () => {
  let ctx: AuthIntegrationApp;
  let projectModel: Model<ProjectDocument>;
  let publisher: InMemoryEventPublisher;
  let ownerId: string;
  let otherId: string;
  let ownerToken: string;
  let otherToken: string;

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

  const createProject = async (token = ownerToken) => {
    const res = await request(ctx.url)
      .post('/api/projects')
      .set(auth(token))
      .send({ name: 'Projeto original', description: 'Descrição original' });

    expect(res.status).toBe(201);
    publisher.clear();
    return res.body;
  };

  const patchProject = (id: string, body: object, token = ownerToken) =>
    request(ctx.url).patch(`/api/projects/${id}`).set(auth(token)).send(body);

  const listProjects = (token = ownerToken) =>
    request(ctx.url).get('/api/projects').set(auth(token));

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    projectModel = ctx.app.get<Model<ProjectDocument>>(
      getModelToken(Project.name),
    );
    publisher = ctx.app.get<InMemoryEventPublisher>(EventPublisher, {
      strict: false,
    });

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
    await projectModel.deleteMany({
      ownerId: {
        $in: [new Types.ObjectId(ownerId), new Types.ObjectId(otherId)],
      },
    });
    publisher.clear();
  });

  afterAll(async () => {
    if (!ctx) return;
    try {
      await projectModel?.deleteMany({
        ownerId: {
          $in: [new Types.ObjectId(ownerId), new Types.ObjectId(otherId)],
        },
      });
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

  it('renomeia e altera a descrição, atualiza updatedAt e publica project.updated', async () => {
    const created = await createProject();
    await new Promise((resolve) => setTimeout(resolve, 10));

    const res = await patchProject(created.id, {
      name: '  Projeto Editado  ',
      description: '  Descrição editada  ',
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: created.id,
      name: 'Projeto Editado',
      description: 'Descrição editada',
      ownerId,
    });
    expect(res.body.createdAt).toBe(created.createdAt);
    expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(
      Date.parse(created.updatedAt),
    );

    const stored = await projectModel.findById(created.id);
    expect(stored).toMatchObject({
      name: 'Projeto Editado',
      description: 'Descrição editada',
    });

    expect(publisher.published).toEqual([
      {
        topic: 'projects',
        payload: {
          type: 'project.updated',
          projectId: created.id,
          ownerId,
          name: 'Projeto Editado',
          description: 'Descrição editada',
        },
      },
    ]);

    const listed = await listProjects();
    expect(listed.status).toBe(200);
    expect(listed.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: created.id,
          name: 'Projeto Editado',
          description: 'Descrição editada',
        }),
      ]),
    );
  });

  it('rejeita payload vazio com 400 e mantém o projeto inalterado', async () => {
    const created = await createProject();
    const before = await projectModel
      .findById(created.id)
      .lean<Pick<Project, 'name' | 'description'> & { updatedAt: Date }>();

    const res = await patchProject(created.id, {});

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      statusCode: 400,
      errors: expect.any(Array),
    });
    const after = await projectModel
      .findById(created.id)
      .lean<Pick<Project, 'name' | 'description'> & { updatedAt: Date }>();
    expect(after?.name).toBe('Projeto original');
    expect(after?.description).toBe('Descrição original');
    expect(after?.updatedAt.toISOString()).toBe(
      before?.updatedAt.toISOString(),
    );
    expect(publisher.published).toEqual([]);
  });

  it('rejeita campo desconhecido com 400 e não persiste a alteração', async () => {
    const created = await createProject();

    const res = await patchProject(created.id, {
      name: 'Nome inválido',
      unknownField: true,
    });

    expect(res.status).toBe(400);
    const stored = await projectModel.findById(created.id);
    expect(stored?.name).toBe('Projeto original');
    expect(publisher.published).toEqual([]);
  });

  it('retorna 403 quando outro usuário tenta editar o projeto', async () => {
    const created = await createProject();

    const res = await patchProject(
      created.id,
      { name: 'Tentativa de edição' },
      otherToken,
    );

    expect(res.status).toBe(403);
    const stored = await projectModel.findById(created.id);
    expect(stored?.name).toBe('Projeto original');
    expect(publisher.published).toEqual([]);
  });

  it('retorna 404 para projeto inexistente', async () => {
    const res = await patchProject(new Types.ObjectId().toString(), {
      name: 'Inexistente',
    });

    expect(res.status).toBe(404);
    expect(publisher.published).toEqual([]);
  });
});
