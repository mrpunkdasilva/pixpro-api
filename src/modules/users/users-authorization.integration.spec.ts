import { randomUUID } from 'node:crypto';

const email = `${randomUUID()}@users-authorization.test`;
const password = 'Senha1234';
process.env.ADMIN_EMAIL = ` ${email.toUpperCase()} `;
process.env.ADMIN_PASSWORD = password;

import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { Model } from 'mongoose';
import request from 'supertest';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';
import { AdminSeedService } from '../auth/admin-seed.service';
import { LoginResponseDto } from '../auth/dto/login.dto';
import {
  UserProjection,
  USERS_READ_CONNECTION,
} from './cqrs/user-projection.schema';

describe('Autorização de /api/users', () => {
  const ip = '127.0.0.25';
  const base = '/api/users';
  const userEmail = `user-${email}`;
  let ctx: AuthIntegrationApp;
  let projections: Model<UserProjection>;
  let admin: LoginResponseDto;
  let user: LoginResponseDto;
  const http = () => request(ctx.url);
  const bearer = (session: LoginResponseDto) => ({
    type: 'bearer' as const,
    token: session.accessToken,
  });

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(ip);
    projections = ctx.app.get(
      getModelToken(UserProjection.name, USERS_READ_CONNECTION),
    );
    await ctx.redis.del(`rl:register:ip:${ip}`);
    await ctx
      .post('/api/auth/register', {
        name: 'Usuário',
        email: userEmail,
        password,
      })
      .expect(201)
      .expect(({ body }) => expect(body.roles).toEqual(['USER']));
    const login = async (address: string): Promise<LoginResponseDto> => {
      const result = await ctx
        .post('/api/auth/login', { email: address, password })
        .expect(200);
      return result.body;
    };
    admin = await login(email);
    user = await login(userEmail);

    // A entrega pelo Kafka é verificada separadamente na suíte CQRS.
    await projections.insertMany(
      [admin.user, user.user].map(({ id, name, email: address }) => ({
        _id: id,
        name,
        email: address,
        status: 'ACTIVE',
        revision: 1,
      })),
    );
  }, 30_000);

  afterAll(async () => {
    if (!ctx) return;
    try {
      await projections?.deleteMany({
        email: { $in: [email, userEmail] },
      });
      await ctx.userModel.deleteMany({ email: { $in: [email, userEmail] } });
      await ctx.redis.del(`rl:register:ip:${ip}`);
    } finally {
      await ctx.app.close();
    }
  });

  const expectError = (req: request.Test, statusCode: number) =>
    req.expect(statusCode).expect(({ body, headers }) => {
      expect(body).toEqual({
        statusCode,
        message: expect.any(String),
        errors: [],
        timestamp: expect.any(String),
        path: expect.stringMatching(/^\/api\/users/),
        requestId: headers['x-request-id'],
      });
      expect(body.requestId).toEqual(expect.any(String));
    });

  it('retorna 401 em todas as rotas sem token e rejeita um token inválido', async () => {
    const path = `${base}/${user.user.id}`;
    for (const req of [
      http().get(base),
      http().post(base),
      http().get(path),
      http().patch(path),
      http().delete(path),
      http().get(`${base}/me`),
      http().patch(`${base}/me`),
      http().post(`${base}/me/change-password`),
      http().delete(`${base}/me`),
      http().get(`${base}/me/preferences`),
      http().patch(`${base}/me/preferences`),
      http().get(`${base}/me`).auth('token-invalido', { type: 'bearer' }),
      http().get(base).auth('token-invalido', { type: 'bearer' }),
    ]) {
      await expectError(req, 401);
    }
  });

  it('retorna 403 para USER em rotas administrativas ou de outra conta', async () => {
    const own = `${base}/${user.user.id}`;
    const other = `${base}/${admin.user.id}`;
    const { token, type } = bearer(user);
    for (const req of [
      http().get(base),
      http().post(base),
      http().delete(own),
      http().get(other),
      http()
        .patch(other)
        .send({ roles: ['ADMIN'] }),
    ]) {
      await expectError(req.auth(token, { type }), 403);
    }
  });

  it('não aplica 403 nas rotas /users/me para USER', async () => {
    const { token, type } = bearer(user);
    await http().get(`${base}/me`).auth(token, { type }).expect(200);
    await http()
      .get(`${base}/me/preferences`)
      .auth(token, { type })
      .expect(200);
    await http()
      .patch(`${base}/me`)
      .auth(token, { type })
      .send({ name: 'Perfil próprio' })
      .expect(200);
    await http()
      .patch(`${base}/me/preferences`)
      .auth(token, { type })
      .send({ theme: 'dark' })
      .expect(200);
    await http()
      .post(`${base}/me/change-password`)
      .auth(token, { type })
      .send({ currentPassword: 'senha-errada', newPassword: 'NovaSenha5678' })
      .expect(401);
    await http()
      .delete(`${base}/me`)
      .auth(token, { type })
      .send({ password: 'senha-errada' })
      .expect(401);
  });

  it('permite consultar e editar a própria conta sem alterar o papel', async () => {
    expect(user.user.roles).toEqual(['USER']);
    const path = `${base}/${user.user.id.toUpperCase()}`;
    const { token, type } = bearer(user);
    await http()
      .get(path)
      .auth(token, { type })
      .expect(200)
      .expect(({ body }) => expect(body.id).toBe(user.user.id));
    await http()
      .patch(path)
      .auth(token, { type })
      .send({ roles: ['ADMIN'] })
      .expect(400);
    await http()
      .patch(path)
      .auth(token, { type })
      .send({ name: 'Nome atualizado' })
      .expect(200)
      .expect(({ body }) => expect(body.name).toBe('Nome atualizado'));
    expect(await ctx.userModel.findById(user.user.id)).toMatchObject({
      roles: ['USER'],
    });
  });

  it('permite ao ADMIN listar, criar, consultar, editar e excluir usuários', async () => {
    expect(admin.user.roles).toEqual(['ADMIN']);
    const path = `${base}/${user.user.id}`;
    const { token, type } = bearer(admin);
    await http()
      .get(base)
      .auth(token, { type })
      .query({ search: email })
      .expect(200);
    await http().get(path).auth(token, { type }).expect(200);
    await http()
      .patch(path)
      .auth(token, { type })
      .send({ name: 'Revisado' })
      .expect(200);

    const createdEmail = `created-${email}`;
    let createdId: string | undefined;
    try {
      const { body } = await http()
        .post(base)
        .auth(token, { type })
        .send({ name: 'Nova conta', email: createdEmail, password })
        .expect(201);
      createdId = body.id as string;
      await ctx
        .post('/api/auth/login', { email: createdEmail, password })
        .expect(200)
        .expect(({ body }) =>
          expect(body.user).toMatchObject({ id: createdId, roles: ['USER'] }),
        );
      await http()
        .delete(`${base}/${createdId}`)
        .auth(token, { type })
        .expect(204);
      expect(await ctx.userModel.findById(createdId)).toMatchObject({
        deleted: true,
      });
    } finally {
      await ctx.userModel.deleteMany({
        $or: [{ email: createdEmail }, { email: `deleted:${createdId}` }],
      });
    }
  });

  it('preserva a conta ADMIN em uma nova execução do seed', async () => {
    const before = await ctx.userModel
      .findById(admin.user.id)
      .select('+passwordHash');
    await ctx.app.get(AdminSeedService).onApplicationBootstrap();
    expect(await ctx.userModel.countDocuments({ email })).toBe(1);
    expect(
      await ctx.userModel.findById(admin.user.id).select('+passwordHash'),
    ).toMatchObject({
      passwordHash: before?.passwordHash,
      roles: ['ADMIN'],
    });
  });

  it('recusa promover uma conta USER pelo seed', async () => {
    const config = ctx.app.get(ConfigService);
    config.set('ADMIN_EMAIL', userEmail);
    try {
      await expect(
        ctx.app.get(AdminSeedService).onApplicationBootstrap(),
      ).rejects.toThrow(
        'ADMIN_EMAIL já pertence a uma conta sem o papel ADMIN.',
      );
      expect(await ctx.userModel.findById(user.user.id)).toMatchObject({
        roles: ['USER'],
      });
    } finally {
      config.set('ADMIN_EMAIL', email);
    }
  });

  it('documenta autenticação e autorização em todas as operações', () => {
    const document = SwaggerModule.createDocument(
      ctx.app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const collection = document.paths[base];
    const item = document.paths[`${base}/{id}`];
    const me = document.paths[`${base}/me`];
    const mePreferences = document.paths[`${base}/me/preferences`];
    const meChangePassword = document.paths[`${base}/me/change-password`];
    for (const operation of [
      collection.get,
      collection.post,
      item.get,
      item.patch,
      item.delete,
      me.get,
      me.patch,
      me.delete,
      meChangePassword.post,
      mePreferences.get,
      mePreferences.patch,
    ]) {
      expect(operation?.security).toEqual([{ bearer: [] }]);
      expect(operation?.responses).toHaveProperty('401');
      expect(operation?.responses).toHaveProperty('403');
    }
  });
});
