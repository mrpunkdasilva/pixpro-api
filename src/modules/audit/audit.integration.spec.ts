import { ValidationPipe } from '@nestjs/common';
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
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';

const JWT_SECRET = 'audit-integration-secret-key';
const PAGE = {
  items: [
    {
      id: 'audit-1',
      actor: 'admin@example.com',
      action: 'auth.login_succeeded',
      target: 'maria@example.com',
      targetType: 'user',
      metadata: { from: 'USER', accessToken: '[REDACTED]' },
      details: 'from=USER; accessToken=[REDACTED]',
      occurredAt: '2026-11-26T12:00:00.000Z',
      createdAt: '2026-11-26T12:00:00.000Z',
    },
  ],
  totalItems: 1,
  totalPages: 1,
  currentPage: 1,
};

describe('/api/admin/audit (integration)', () => {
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
  const service = { search: jest.fn() };

  beforeAll(async () => {
    service.search.mockResolvedValue(PAGE);
    const moduleRef = await Test.createTestingModule({
      controllers: [AuditController],
      providers: [
        { provide: AuditService, useValue: service },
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
        exceptionFactory: createValidationException,
      }),
    );
    await app.init();
  });

  beforeEach(() => jest.clearAllMocks());

  afterAll(async () => {
    await app?.close();
  });

  it('searches with validated filters for an ADMIN JWT', async () => {
    service.search.mockResolvedValueOnce(PAGE);
    const response = await request(app.getHttpServer())
      .get('/api/admin/audit')
      .query({
        actor: 'admin@example.com',
        action: 'auth.login',
        target: 'maria@example.com',
        from: '2026-11-01T00:00:00.000Z',
        to: '2026-11-30T00:00:00.000Z',
        page: 2,
        limit: 20,
      })
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(200);

    expect(response.body).toEqual(PAGE);
    expect(service.search).toHaveBeenCalledWith({
      actor: 'admin@example.com',
      action: 'auth.login',
      target: 'maria@example.com',
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-30T00:00:00.000Z',
      page: 2,
      limit: 20,
    });
  });

  it('rejects anonymous, invalid and non-admin callers', async () => {
    await request(app.getHttpServer()).get('/api/admin/audit').expect(401);
    await request(app.getHttpServer())
      .get('/api/admin/audit')
      .auth(invalidToken(), { type: 'bearer' })
      .expect(401);
    await request(app.getHttpServer())
      .get('/api/admin/audit')
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(403);
  });

  it('rejects invalid ranges and extra fields', async () => {
    await request(app.getHttpServer())
      .get('/api/admin/audit')
      .query({
        from: '2026-11-30T00:00:00.000Z',
        to: '2026-11-01T00:00:00.000Z',
      })
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/admin/audit')
      .query({ page: 0 })
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/admin/audit')
      .query({ secret: 'x' })
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(400);
  });

  it('documents the read-only search endpoint', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('audit').build(),
    );
    const operation = document.paths['/api/admin/audit']?.get;
    expect(document.paths['/api/admin/audit']).toBeDefined();
    expect(Object.keys(document.paths['/api/admin/audit'])).toEqual(['get']);
    expect(operation?.security).toEqual([{ bearer: [] }]);
    for (const status of ['400', '401', '403']) {
      expect(operation?.responses).toHaveProperty(status);
    }
    expect(JSON.stringify(document)).not.toContain('password');
  });
});
