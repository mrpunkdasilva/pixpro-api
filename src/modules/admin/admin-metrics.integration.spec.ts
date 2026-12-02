import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Reflector } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { createValidationException } from '../shared/errors/validation-error.mapper';
import { Role } from '../users/enums/role.enum';
import { UsersService } from '../users/users.service';
import { AdminMetricsController } from './admin-metrics.controller';
import { AdminMetricsService } from './admin-metrics.service';

const JWT_SECRET = 'admin-metrics-integration-secret-key';
const ADMIN_PERIOD = {
  days: 30,
  from: '2026-10-28T00:00:00.000Z',
  to: '2026-11-27T00:00:00.000Z',
  previousFrom: '2026-09-28T00:00:00.000Z',
  previousTo: '2026-10-28T00:00:00.000Z',
};
const VALUES = { current: 10, previous: 4 };
const FLAT_VALUES = {
  totalUsers: 12,
  activeUsers: 9,
  totalProjects: 7,
  totalImages: 8,
  totalStorageBytes: 8192,
  jobsToday: 4,
  failureRate: 25,
  averageProcessingTimeSeconds: 12.5,
};

describe('GET /api/admin/metrics (integration)', () => {
  let app: NestExpressApplication;
  const getMetrics = jest.fn();
  const jwt = new JwtService({ secret: JWT_SECRET });
  const token = (role: Role) =>
    jwt.sign({
      sub: 'user-1',
      email: 'user@example.com',
      roles: [role],
      tokenVersion: 0,
    });
  const invalidToken = () =>
    new JwtService({ secret: 'invalid-secret' }).sign({
      sub: 'user-1',
      email: 'user@example.com',
      roles: [Role.ADMIN],
      tokenVersion: 0,
    });

  beforeAll(async () => {
    getMetrics.mockImplementation((days: number) =>
      Promise.resolve({
        period: { ...ADMIN_PERIOD, days },
        users: VALUES,
        projects: VALUES,
        images: VALUES,
        jobs: VALUES,
        storageBytes: VALUES,
        errorRate: { current: 33.33, previous: 40 },
        jobFailureRate: { current: 16.67, previous: 50 },
        ...FLAT_VALUES,
      }),
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [AdminMetricsController],
      providers: [
        { provide: AdminMetricsService, useValue: { getMetrics } },
        Reflector,
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: new ConfigService({ JWT_SECRET }),
        },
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
    getMetrics.mockClear();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns the complete JSON shape for a real ADMIN JWT', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/admin/metrics')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(200);

    expect(response.headers['content-type']).toContain('application/json');
    expect(response.body).toEqual({
      period: ADMIN_PERIOD,
      users: VALUES,
      projects: VALUES,
      images: VALUES,
      jobs: VALUES,
      storageBytes: VALUES,
      errorRate: { current: 33.33, previous: 40 },
      jobFailureRate: { current: 16.67, previous: 50 },
      ...FLAT_VALUES,
    });
    expect(getMetrics).toHaveBeenCalledWith(30);
  });

  it('defaults to 30 and accepts each supported period', async () => {
    for (const days of [7, 30, 90]) {
      await request(app.getHttpServer())
        .get('/api/admin/metrics')
        .query({ period: days })
        .auth(token(Role.ADMIN), { type: 'bearer' })
        .expect(200)
        .expect(({ body }) => expect(body.period.days).toBe(days));
      expect(getMetrics).toHaveBeenCalledWith(days);
    }
  });

  it('rejects an invalid period with 400 through the ValidationPipe', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/admin/metrics')
      .query({ period: 31 })
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(400);

    expect(response.body.message).toBe('Validation failed');
    expect(response.body.errors).toEqual([
      expect.objectContaining({ field: 'period' }),
    ]);
    expect(getMetrics).not.toHaveBeenCalled();
  });

  it('returns 403 for a USER JWT', async () => {
    await request(app.getHttpServer())
      .get('/api/admin/metrics')
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(403);

    expect(getMetrics).not.toHaveBeenCalled();
  });

  it('returns 401 without a token', async () => {
    await request(app.getHttpServer()).get('/api/admin/metrics').expect(401);

    expect(getMetrics).not.toHaveBeenCalled();
  });

  it('returns 401 for an invalid token', async () => {
    await request(app.getHttpServer())
      .get('/api/admin/metrics')
      .auth(invalidToken(), { type: 'bearer' })
      .expect(401);

    expect(getMetrics).not.toHaveBeenCalled();
  });

  it('documents bearer auth and the 400, 401, 403 and 503 responses', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const operation = document.paths['/api/admin/metrics']?.get;

    expect(operation?.security).toEqual([{ bearer: [] }]);
    expect(operation?.responses).toHaveProperty('200');
    expect(operation?.responses).toHaveProperty('400');
    expect(operation?.responses).toHaveProperty('401');
    expect(operation?.responses).toHaveProperty('403');
    expect(operation?.responses).toHaveProperty('503');

    const schema = (
      operation?.responses['200'] as {
        content?: Record<string, { schema?: { $ref?: string } }>;
      }
    )?.content?.['application/json']?.schema;
    const ref = schema?.$ref?.split('/').pop() ?? '';
    const component = document.components?.schemas?.[ref] as
      { properties?: Record<string, unknown> } | undefined;
    for (const field of Object.keys(FLAT_VALUES)) {
      expect(component?.properties).toHaveProperty(field, {
        type: 'number',
        minimum: 0,
      });
    }
  });
});
