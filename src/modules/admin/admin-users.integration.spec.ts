import { ConflictException, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { createValidationException } from '../shared/errors/validation-error.mapper';
import { Role } from '../users/enums/role.enum';
import { UsersService } from '../users/users.service';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';

const JWT_SECRET = 'admin-users-integration-secret-key';
const USER = {
  id: 'u-1',
  name: 'Maria Silva',
  email: 'maria@example.com',
  roles: [Role.USER],
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
};
const PAGE = { items: [USER], totalItems: 1, totalPages: 1, currentPage: 1 };
const SELF_CONFLICT = () =>
  new ConflictException({
    message: 'admin_user_self_action_forbidden',
    code: 'admin_user_self_action_forbidden',
    status: 'ACTIVE',
    currentStatus: 'ACTIVE',
  });

describe('/api/admin/users (integration)', () => {
  let app: NestExpressApplication;
  const jwt = new JwtService({ secret: JWT_SECRET });
  const token = (role: Role) =>
    jwt.sign({
      sub: 'admin-1',
      email: 'admin@example.com',
      roles: [role],
      tokenVersion: 0,
    });
  const invalidToken = () =>
    new JwtService({ secret: 'other-secret' }).sign({
      sub: 'admin-1',
      email: 'admin@example.com',
      roles: [Role.ADMIN],
      tokenVersion: 0,
    });
  const service = {
    list: jest.fn(),
    update: jest.fn(),
    changeRole: jest.fn(),
    setStatus: jest.fn(),
    deleteUser: jest.fn(),
    requestPasswordReset: jest.fn(),
    listAudit: jest.fn(),
  };

  beforeAll(async () => {
    service.list.mockResolvedValue(PAGE);
    service.update.mockResolvedValue({ ...USER, roles: [Role.ADMIN] });
    service.changeRole.mockResolvedValue({ ...USER, roles: [Role.ADMIN] });
    service.setStatus.mockResolvedValue({ ...USER, status: 'INACTIVE' });
    service.deleteUser.mockResolvedValue(undefined);
    service.requestPasswordReset.mockResolvedValue(undefined);
    service.listAudit.mockResolvedValue(PAGE);

    const moduleRef = await Test.createTestingModule({
      controllers: [AdminUsersController],
      providers: [
        { provide: AdminUsersService, useValue: service },
        Reflector,
        JwtStrategy,
        { provide: ConfigService, useValue: new ConfigService({ JWT_SECRET }) },
        {
          provide: UsersService,
          useValue: { getTokenVersion: jest.fn().mockResolvedValue(0) },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
        exceptionFactory: createValidationException,
      }),
    );
    await app.init();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service.list.mockResolvedValue(PAGE);
    service.update.mockResolvedValue({ ...USER, roles: [Role.ADMIN] });
    service.changeRole.mockResolvedValue({ ...USER, roles: [Role.ADMIN] });
    service.setStatus.mockResolvedValue({ ...USER, status: 'INACTIVE' });
    service.deleteUser.mockResolvedValue(undefined);
    service.requestPasswordReset.mockResolvedValue(undefined);
    service.listAudit.mockResolvedValue(PAGE);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('lists users for an ADMIN JWT with validated filters', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/admin/users')
      .query({
        page: 2,
        limit: 20,
        search: 'maria',
        role: 'USER',
        status: 'ACTIVE',
      })
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(200);

    expect(response.body).toEqual(PAGE);
    expect(service.list).toHaveBeenCalledWith({
      page: 2,
      limit: 20,
      search: 'maria',
      role: Role.USER,
      status: 'ACTIVE',
    });
  });

  it('rejects invalid filters with 400', async () => {
    for (const query of [
      { role: 'OWNER' },
      { status: 'SUSPENDED' },
      { page: 0 },
    ]) {
      const response = await request(app.getHttpServer())
        .get('/api/admin/users')
        .query(query)
        .auth(token(Role.ADMIN), { type: 'bearer' })
        .expect(400);
      expect(response.body.message).toBe('Validation failed');
    }
    expect(service.list).not.toHaveBeenCalled();
  });

  it('updates role and status through the canonical route', async () => {
    const response = await request(app.getHttpServer())
      .patch('/api/admin/users/u-1')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .send({ role: Role.ADMIN, status: 'INACTIVE' })
      .expect(200);

    expect(response.body.roles).toEqual([Role.ADMIN]);
    expect(service.update).toHaveBeenCalledWith(
      'u-1',
      { role: Role.ADMIN, status: 'INACTIVE' },
      {
        id: 'admin-1',
        email: 'admin@example.com',
        roles: [Role.ADMIN],
        tokenVersion: 0,
      },
    );
  });

  it('requires at least one canonical update field', async () => {
    const response = await request(app.getHttpServer())
      .patch('/api/admin/users/u-1')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .send({})
      .expect(400);

    expect(response.body.message).toBe('Validation failed');
    expect(service.update).not.toHaveBeenCalled();
  });

  it('rejects null status with 400', async () => {
    const response = await request(app.getHttpServer())
      .patch('/api/admin/users/u-1')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .send({ status: null })
      .expect(400);

    expect(response.body.message).toBe('Validation failed');
    expect(service.update).not.toHaveBeenCalled();
  });

  it('maps self-deactivation and self-demotion to 409 on every route', async () => {
    service.update.mockRejectedValueOnce(SELF_CONFLICT());
    const canonical = await request(app.getHttpServer())
      .patch('/api/admin/users/admin-1')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .send({ status: 'INACTIVE' })
      .expect(409);
    expect(canonical.body).toMatchObject({
      code: 'admin_user_self_action_forbidden',
      status: 'ACTIVE',
    });

    service.setStatus.mockRejectedValueOnce(SELF_CONFLICT());
    const statusAlias = await request(app.getHttpServer())
      .patch('/api/admin/users/admin-1/status')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .send({ status: 'INACTIVE' })
      .expect(409);
    expect(statusAlias.body.code).toBe('admin_user_self_action_forbidden');

    service.changeRole.mockRejectedValueOnce(SELF_CONFLICT());
    await request(app.getHttpServer())
      .patch('/api/admin/users/admin-1/role')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .send({ role: Role.USER })
      .expect(409);
  });

  it('maps uppercase self-id attempts to 409 with no mutation', async () => {
    service.update.mockRejectedValue(SELF_CONFLICT());
    service.changeRole.mockRejectedValue(SELF_CONFLICT());
    service.setStatus.mockRejectedValue(SELF_CONFLICT());
    service.deleteUser.mockRejectedValue(SELF_CONFLICT());

    const upperActor = jwt.sign({
      sub: 'ADMIN-1',
      email: 'admin@example.com',
      roles: [Role.ADMIN],
      tokenVersion: 0,
    });

    const cases = [
      () =>
        request(app.getHttpServer())
          .patch('/api/admin/users/admin-1')
          .auth(upperActor, { type: 'bearer' })
          .send({ status: 'INACTIVE' }),
      () =>
        request(app.getHttpServer())
          .patch('/api/admin/users/admin-1/role')
          .auth(upperActor, { type: 'bearer' })
          .send({ role: Role.USER }),
      () =>
        request(app.getHttpServer())
          .patch('/api/admin/users/admin-1/status')
          .auth(upperActor, { type: 'bearer' })
          .send({ status: 'INACTIVE' }),
      () =>
        request(app.getHttpServer())
          .delete('/api/admin/users/admin-1')
          .auth(upperActor, { type: 'bearer' }),
    ];

    for (const call of cases) {
      const response = await call().expect(409);
      expect(response.body).toMatchObject({
        code: 'admin_user_self_action_forbidden',
      });
    }
  });

  it('keeps the role and status aliases delegating to the service', async () => {
    await request(app.getHttpServer())
      .patch('/api/admin/users/u-1/role')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .send({ role: Role.ADMIN })
      .expect(200);
    expect(service.changeRole).toHaveBeenCalledWith(
      'u-1',
      Role.ADMIN,
      expect.any(Object),
    );

    await request(app.getHttpServer())
      .patch('/api/admin/users/u-1/status')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .send({ status: 'INACTIVE' })
      .expect(200);
    expect(service.setStatus).toHaveBeenCalledWith(
      'u-1',
      'INACTIVE',
      expect.any(Object),
    );
  });

  it('soft-deletes another user and refuses self-deletion with 409', async () => {
    await request(app.getHttpServer())
      .delete('/api/admin/users/u-1')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(204);
    expect(service.deleteUser).toHaveBeenCalledWith('u-1', expect.any(Object));

    service.deleteUser.mockRejectedValueOnce(SELF_CONFLICT());
    const response = await request(app.getHttpServer())
      .delete('/api/admin/users/admin-1')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(409);
    expect(response.body).toMatchObject({
      code: 'admin_user_self_action_forbidden',
      currentStatus: 'ACTIVE',
    });
  });

  it('dispatches an administrative reset on the canonical route and alias', async () => {
    for (const path of ['reset-password', 'password-reset']) {
      await request(app.getHttpServer())
        .post(`/api/admin/users/u-1/${path}`)
        .auth(token(Role.ADMIN), { type: 'bearer' })
        .expect(202);
    }

    expect(service.requestPasswordReset).toHaveBeenCalledTimes(2);
    expect(service.requestPasswordReset).toHaveBeenCalledWith(
      'u-1',
      expect.any(Object),
    );
  });

  it('returns the audit page for a target', async () => {
    await request(app.getHttpServer())
      .get('/api/admin/users/u-1/audit')
      .query({ page: 1, limit: 5 })
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(200);

    expect(service.listAudit).toHaveBeenCalledWith('u-1', 1, 5);
  });

  it('rejects USER, missing and invalid tokens on every route', async () => {
    const calls = [
      () => request(app.getHttpServer()).get('/api/admin/users'),
      () =>
        request(app.getHttpServer())
          .patch('/api/admin/users/u-1')
          .send({ role: 'ADMIN' }),
      () =>
        request(app.getHttpServer())
          .patch('/api/admin/users/u-1/role')
          .send({ role: 'ADMIN' }),
      () =>
        request(app.getHttpServer())
          .patch('/api/admin/users/u-1/status')
          .send({ status: 'ACTIVE' }),
      () => request(app.getHttpServer()).delete('/api/admin/users/u-1'),
      () =>
        request(app.getHttpServer()).post(
          '/api/admin/users/u-1/reset-password',
        ),
      () =>
        request(app.getHttpServer()).post(
          '/api/admin/users/u-1/password-reset',
        ),
      () => request(app.getHttpServer()).get('/api/admin/users/u-1/audit'),
    ];

    for (const call of calls) {
      await call().auth(token(Role.USER), { type: 'bearer' }).expect(403);
      await call().expect(401);
      await call().auth(invalidToken(), { type: 'bearer' }).expect(401);
    }
    expect(service.list).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
    expect(service.changeRole).not.toHaveBeenCalled();
    expect(service.setStatus).not.toHaveBeenCalled();
    expect(service.deleteUser).not.toHaveBeenCalled();
    expect(service.requestPasswordReset).not.toHaveBeenCalled();
    expect(service.listAudit).not.toHaveBeenCalled();
  });

  it('documents bearer auth and the error contract on every operation', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const operations = [
      document.paths['/api/admin/users']?.get,
      document.paths['/api/admin/users/{id}']?.patch,
      document.paths['/api/admin/users/{id}/role']?.patch,
      document.paths['/api/admin/users/{id}/status']?.patch,
      document.paths['/api/admin/users/{id}']?.delete,
      document.paths['/api/admin/users/{id}/reset-password']?.post,
      document.paths['/api/admin/users/{id}/password-reset']?.post,
      document.paths['/api/admin/users/{id}/audit']?.get,
    ];

    for (const operation of operations) {
      expect(operation?.security).toEqual([{ bearer: [] }]);
      for (const status of ['401', '403', '404']) {
        expect(operation?.responses).toHaveProperty(status);
      }
    }
    for (const operation of operations.slice(1, 5)) {
      expect(operation?.responses).toHaveProperty('409');
    }
    for (const operation of [
      operations[0],
      operations[1],
      operations[2],
      operations[3],
      operations[5],
      operations[6],
      operations[7],
    ]) {
      expect(operation?.responses).toHaveProperty('400');
    }
  });
});
