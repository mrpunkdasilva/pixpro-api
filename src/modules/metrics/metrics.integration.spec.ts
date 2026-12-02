import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { Role } from '../users/enums/role.enum';
import { UsersService } from '../users/users.service';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

const JWT_SECRET = 'metrics-integration-secret-key';

describe('GET /api/metrics (integration)', () => {
  const render = jest.fn().mockResolvedValue('http_requests_total 1\n');

  describe('com guard de autenticação simulado', () => {
    let app: NestExpressApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [MetricsController],
        providers: [
          { provide: MetricsService, useValue: { render } },
          Reflector,
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (context: ExecutionContext) => {
            const req = context.switchToHttp().getRequest<{
              headers: Record<string, string | undefined>;
              user?: { roles: Role[] };
            }>();
            if (!req.headers.authorization) throw new UnauthorizedException();
            req.user = {
              roles:
                req.headers['x-test-role'] === 'ADMIN'
                  ? [Role.ADMIN]
                  : [Role.USER],
            };
            return true;
          },
        })
        .compile();

      app = moduleRef.createNestApplication<NestExpressApplication>();
      app.setGlobalPrefix('api');
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
    });

    it('returns the Prometheus exposition for an ADMIN token', async () => {
      const response = await request(app.getHttpServer())
        .get('/api/metrics')
        .auth('token', { type: 'bearer' })
        .set('x-test-role', 'ADMIN')
        .expect(200);

      expect(response.headers['content-type']).toContain('text/plain');
      expect(response.text).toContain('http_requests_total 1');
      expect(render).toHaveBeenCalled();
    });

    it('rejects anonymous requests with 401', async () => {
      await request(app.getHttpServer()).get('/api/metrics').expect(401);
    });

    it('rejects non-admin users with 403', async () => {
      await request(app.getHttpServer())
        .get('/api/metrics')
        .auth('token', { type: 'bearer' })
        .set('x-test-role', 'USER')
        .expect(403);
    });
  });

  describe('com autenticação JWT real', () => {
    let app: NestExpressApplication;
    const jwt = new JwtService({ secret: JWT_SECRET });
    const token = (role: Role) =>
      jwt.sign({
        sub: 'user-1',
        email: 'user@example.com',
        roles: [role],
        tokenVersion: 0,
      });

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [MetricsController],
        providers: [
          { provide: MetricsService, useValue: { render } },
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
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
    });

    it('aceita token JWT de ADMIN', async () => {
      await request(app.getHttpServer())
        .get('/api/metrics')
        .auth(token(Role.ADMIN), { type: 'bearer' })
        .expect(200);
    });

    it('rejeita token JWT de USER com 403', async () => {
      await request(app.getHttpServer())
        .get('/api/metrics')
        .auth(token(Role.USER), { type: 'bearer' })
        .expect(403);
    });

    it('rejeita requisição sem token com 401', async () => {
      await request(app.getHttpServer()).get('/api/metrics').expect(401);
    });
  });
});
