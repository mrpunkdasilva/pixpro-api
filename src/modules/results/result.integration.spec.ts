import { HttpStatus, NotFoundException, ValidationPipe } from '@nestjs/common';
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
import { ResultsController } from './results.controller';
import { ResultsService } from './results.service';

const JWT_SECRET = 'results-integration-secret';

describe('/api/images/:id/result (integration)', () => {
  let app: NestExpressApplication;
  const jwt = new JwtService({ secret: JWT_SECRET });
  const token = (role: Role) =>
    jwt.sign({
      sub: 'user-1',
      email: 'user@example.com',
      roles: [role],
      tokenVersion: 0,
    });
  const service = { getResult: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ResultsController],
      providers: [
        { provide: ResultsService, useValue: service },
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

  it('returns 200 for a completed result', async () => {
    service.getResult.mockResolvedValue({
      statusCode: HttpStatus.OK,
      body: { status: 'completed', imageId: 'img-1', stageTimings: [] },
    });

    const response = await request(app.getHttpServer())
      .get('/api/images/img-1/result')
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'completed',
      imageId: 'img-1',
    });
    expect(service.getResult).toHaveBeenCalledWith('img-1', expect.anything());
  });

  it('returns 202 while the job is running', async () => {
    service.getResult.mockResolvedValue({
      statusCode: HttpStatus.ACCEPTED,
      body: { status: 'running', imageId: 'img-1', progress: 25 },
    });

    await request(app.getHttpServer())
      .get('/api/images/img-1/result')
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(202);
  });

  it('returns 404 when there is no result and no job', async () => {
    service.getResult.mockRejectedValue(
      new NotFoundException('Resultado não encontrado.'),
    );

    await request(app.getHttpServer())
      .get('/api/images/img-1/result')
      .auth(token(Role.USER), { type: 'bearer' })
      .expect(404);
  });

  it('rejects anonymous callers and allows an ADMIN', async () => {
    await request(app.getHttpServer())
      .get('/api/images/img-1/result')
      .expect(401);
    service.getResult.mockResolvedValue({
      statusCode: HttpStatus.OK,
      body: { status: 'completed' },
    });
    await request(app.getHttpServer())
      .get('/api/images/img-1/result')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(200);
  });

  it('documents 200, 202 and 404 with bearer security', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('results').build(),
    );
    const operation = document.paths['/api/images/{id}/result']?.get;
    expect(operation?.security).toEqual([{ bearer: [] }]);
    for (const status of ['200', '202', '404', '401', '403']) {
      expect(operation?.responses).toHaveProperty(status);
    }
  });
});
