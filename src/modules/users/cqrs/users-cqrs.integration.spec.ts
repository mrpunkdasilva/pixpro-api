import { randomUUID } from 'crypto';

const enabled = process.env.CQRS_INTEGRATION === 'true';
const runId = randomUUID();
if (enabled) {
  process.env.KAFKA_USERS_TOPIC = `pixpro.users.test.${runId}`;
  process.env.KAFKA_USERS_DLQ_TOPIC = `pixpro.users.test.${runId}.dlq`;
  process.env.KAFKA_USERS_GROUP_ID = `pixpro-users-test-${runId}`;
}

import { NestExpressApplication } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Kafka } from 'kafkajs';
import request from 'supertest';
import { AppModule } from '../../../app.module';
import { configureApp } from '../../../app.setup';
import { KafkaService } from '../../events/kafka.service';
import { User } from '../schemas/user.schema';
import {
  UserProjection,
  USERS_KAFKA,
  USERS_READ_CONNECTION,
} from './user-projection.schema';
import { UsersOutbox } from './users-outbox';
import { UserQueryCache } from './user-query-cache';

(enabled ? describe : describe.skip)(
  'Users CQRS: MongoDB + Kafka + Redis reais',
  () => {
    let app: NestExpressApplication;
    let users: Model<User>;
    let projections: Model<UserProjection>;
    let kafka: KafkaService;
    let outbox: UsersOutbox;
    let invalidations: jest.SpyInstance;
    let accessToken: string;
    const ids: string[] = [];
    const authenticate = (req: request.Test) =>
      req.auth(accessToken, { type: 'bearer' });

    async function eventually(check: () => Promise<void>) {
      const deadline = Date.now() + 20_000;
      let last: unknown;
      while (Date.now() < deadline) {
        try {
          await check();
          return;
        } catch (error) {
          last = error;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw last;
    }

    beforeAll(async () => {
      // Não permitir que o teste remova dados de uma base de desenvolvimento.
      for (const uri of [
        process.env.MONGODB_URI,
        process.env.MONGODB_READ_URI,
      ]) {
        if (!uri || !/_cqrs_test(?:\?|$)/.test(uri))
          throw new Error(
            'Use explicit MongoDB database names ending in _cqrs_test',
          );
      }
      const module = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app = module.createNestApplication<NestExpressApplication>();
      configureApp(app);
      await app.init();
      users = app.get(getModelToken(User.name));
      projections = app.get(
        getModelToken(UserProjection.name, USERS_READ_CONNECTION),
      );
      kafka = app.get(USERS_KAFKA);
      outbox = app.get(UsersOutbox);
      invalidations = jest.spyOn(app.get(UserQueryCache), 'invalidate');
      await Promise.all([users.createIndexes(), projections.createIndexes()]);
      const adminUser = await users.create({
        name: 'CQRS Admin',
        email: `admin-${runId}@cqrs.test`,
        passwordHash: 'fixture',
        roles: ['ADMIN'],
        projectionPending: false,
      });
      const adminId = adminUser._id.toString();
      ids.push(adminId);
      accessToken = app.get(JwtService).sign({
        sub: adminId,
        email: adminUser.email,
        roles: adminUser.roles,
        tokenVersion: adminUser.tokenVersion,
      });
      // NODE_ENV=test desliga somente a conexão automática e o timer da outbox.
      await kafka.connect();
    }, 120_000);

    afterAll(async () => {
      if (users) await users.deleteMany({ _id: { $in: ids } });
      if (projections) await projections.deleteMany({ _id: { $in: ids } });
      if (kafka) await kafka.disconnect();
      await app?.close();
      if (kafka) {
        const admin = new Kafka({
          brokers: (process.env.KAFKA_BROKERS ?? 'localhost:9094').split(','),
        }).admin();
        try {
          await admin.connect();
          await admin.deleteTopics({
            topics: [
              process.env.KAFKA_USERS_TOPIC!,
              process.env.KAFKA_USERS_DLQ_TOPIC!,
            ],
          });
        } finally {
          await admin.disconnect();
        }
      }
    }, 30_000);

    it('cria, consulta, atualiza e exclui via HTTP com projeção assíncrona e cache invalidado', async () => {
      const response = await authenticate(
        request(app.getHttpServer()).post('/api/users'),
      ).send({
        name: 'CQRS User',
        email: `${runId}@cqrs.test`,
        password: 'Senha1234',
        status: 'ACTIVE',
      });
      expect(response.status).toBe(201);
      const id = response.body.id as string;
      ids.push(id);
      expect(await users.findById(id).lean()).toMatchObject({
        projectionPending: true,
        revision: 1,
      });
      expect(await projections.findById(id)).toBeNull();
      const failedPublish = jest
        .spyOn(kafka, 'publishProcessingEvent')
        .mockRejectedValueOnce(new Error('simulated broker failure'));
      await expect(outbox.flush()).rejects.toThrow('simulated broker failure');
      expect(await users.findById(id).lean()).toMatchObject({
        projectionPending: true,
      });
      expect(await projections.findById(id)).toBeNull();
      failedPublish.mockRestore();
      await outbox.flush();
      await eventually(async () => {
        const res = await authenticate(
          request(app.getHttpServer()).get(`/api/users/${id}`),
        );
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ id, name: 'CQRS User' });
        expect(res.body).not.toHaveProperty('passwordHash');
      });
      const updated = await authenticate(
        request(app.getHttpServer()).patch(`/api/users/${id}`),
      ).send({ name: 'Changed CQRS', status: 'INACTIVE' });
      expect(updated.status).toBe(200);
      await outbox.flush();
      await eventually(async () => {
        const res = await authenticate(
          request(app.getHttpServer()).get(`/api/users/${id}`),
        );
        expect(res.body.name).toBe('Changed CQRS');
      });
      const list = await authenticate(
        request(app.getHttpServer()).get('/api/users'),
      ).query({ status: 'INACTIVE', search: runId });
      expect(list.status).toBe(200);
      expect(list.body.items.map((item: { id: string }) => item.id)).toContain(
        id,
      );
      await authenticate(
        request(app.getHttpServer()).delete(`/api/users/${id}`),
      ).expect(204);
      await outbox.flush();
      await eventually(async () => {
        await authenticate(
          request(app.getHttpServer()).get(`/api/users/${id}`),
        ).expect(404);
      });
      const deleted = await users.findById(id).select('+passwordHash').lean();
      expect(deleted?.deleted).toBe(true);
      expect(deleted?.passwordHash).toBeUndefined();
      // Evento antigo real no broker não pode ressuscitar o usuário.
      const beforeOldEvent = invalidations.mock.calls.length;
      await kafka.publishProcessingEvent(
        {
          eventId: `${id}:1`,
          type: 'users.snapshot',
          version: 1,
          occurredAt: new Date().toISOString(),
          correlationId: runId,
          payload: {
            id,
            revision: 1,
            deleted: false,
            name: 'Old',
            email: 'old@cqrs.test',
            status: 'ACTIVE',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        },
        id,
      );
      await eventually(async () => {
        expect(invalidations.mock.calls.length).toBeGreaterThan(beforeOldEvent);
      });
      expect(await projections.findById(id).lean()).toMatchObject({
        revision: 3,
        deleted: true,
      });
    }, 60_000);

    it('inclui cadastro pela autenticação na projeção sem expor credenciais', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/auth/register')
        .send({
          name: 'Auth CQRS',
          email: `auth-${runId}@cqrs.test`,
          password: 'Senha1234',
        });
      expect(response.status).toBe(201);
      const id = response.body.id as string;
      ids.push(id);
      const login = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: `auth-${runId}@cqrs.test`, password: 'Senha1234' });
      expect(login.status).toBe(200);
      expect(login.body.accessToken).toEqual(expect.any(String));
      await outbox.flush();
      await eventually(async () => {
        const doc = await projections.findById(id).lean();
        expect(doc?.name).toBe('Auth CQRS');
        expect(doc).not.toHaveProperty('passwordHash');
      });
    }, 30_000);

    it('inclui o banco de leitura no readiness real', async () => {
      const response = await request(app.getHttpServer()).get('/health/ready');
      expect(response.status).toBe(200);
      expect(response.body.checks.mongodbRead).toBe('up');
    });
  },
);
