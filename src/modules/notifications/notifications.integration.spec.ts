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
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

const JWT_SECRET = 'notifications-integration-secret';
const PAGE = {
  items: [
    {
      id: 'note-1',
      _id: 'note-1',
      eventId: 'evt-1',
      kind: 'processing.completed',
      titleKey: 'app.notifications.items.completedTitle',
      messageKey: 'app.notifications.items.completedMessage',
      params: { name: 'Foto.jpg' },
      read: false,
      readAt: null,
      createdAt: '2026-11-26T12:00:00.000Z',
      jobId: 'job-1',
      imageId: 'img-1',
      correlationId: 'corr-1',
      resultKeys: { processedKey: 'processed/img-1.webp' },
      cursor: 'cursor-1',
    },
  ],
  page: 1,
  limit: 10,
  total: 1,
  retentionDays: 30,
  unreadCount: 1,
};

describe('/api/notifications (integration)', () => {
  let app: NestExpressApplication;
  const jwt = new JwtService({ secret: JWT_SECRET });
  const token = (role: Role) =>
    jwt.sign({
      sub: 'user-1',
      email: 'user@example.com',
      roles: [role],
      tokenVersion: 0,
    });
  const service = {
    list: jest.fn(),
    listSince: jest.fn(),
  };

  beforeAll(async () => {
    service.list.mockResolvedValue(PAGE);
    service.listSince.mockResolvedValue(PAGE);
    const moduleRef = await Test.createTestingModule({
      controllers: [NotificationsController],
      providers: [
        { provide: NotificationsService, useValue: service },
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

  it('returns the caller history with filters and pagination', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/notifications')
      .query({
        kind: 'processing.completed',
        read: 'false',
        unreadOnly: 'true',
        search: 'Foto',
        page: 2,
        limit: 8,
      })
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(200);

    expect(response.body).toEqual(PAGE);
    expect(service.list).toHaveBeenCalledWith('user-1', {
      kind: 'processing.completed',
      read: false,
      unreadOnly: true,
      search: 'Foto',
      page: 2,
      limit: 8,
    });
  });

  it('forwards a valid since cursor to the recovery query', async () => {
    await request(app.getHttpServer())
      .get('/api/notifications')
      .query({ since: 'cursor-1' })
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(200);

    expect(service.listSince).toHaveBeenCalledWith('user-1', 'cursor-1', {
      since: 'cursor-1',
      page: 1,
      limit: 10,
    });
  });

  it('rejects anonymous callers and invalid queries', async () => {
    await request(app.getHttpServer()).get('/api/notifications').expect(401);
    await request(app.getHttpServer())
      .get('/api/notifications')
      .query({ page: 0 })
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/notifications')
      .query({ limit: 101 })
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/notifications')
      .query({ kind: 'unknown' })
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(400);
    await request(app.getHttpServer())
      .get('/api/notifications')
      .query({ secret: 'x' })
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(400);
  });

  it('allows an ADMIN and documents the endpoint', async () => {
    await request(app.getHttpServer())
      .get('/api/notifications')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(200);

    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('notifications').build(),
    );
    const operation = document.paths['/api/notifications']?.get;
    expect(operation?.security).toEqual([{ bearer: [] }]);
    expect(operation?.responses).toHaveProperty('400');
    expect(operation?.responses).toHaveProperty('401');
    expect(operation?.responses).toHaveProperty('403');
  });
});
