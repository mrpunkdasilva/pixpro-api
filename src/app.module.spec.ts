import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { DEPENDENCY_CHECKERS } from './modules/health/health.types';
import { User } from './modules/users/schemas/user.schema';
import { USERS_READ_CONNECTION } from './modules/users/cqrs/user-projection.schema';
import { REDIS_CLIENT } from './modules/auth/rate-limit/redis.module';

// Mock de modelo padrão para suprir a criação feita pelo forFeature
const mockModel = {
  findOne: jest.fn(),
  find: jest.fn(),
  findById: jest.fn(),
  findByIdAndUpdate: jest.fn(),
  deleteOne: jest.fn(),
  countDocuments: jest.fn(),
};

const mockMongooseConnection = {
  readyState: 1,
  on: jest.fn(),
  once: jest.fn(),
  close: jest.fn().mockResolvedValue(undefined),
  asPromise: jest.fn().mockResolvedValue(undefined),
  model: jest.fn().mockReturnValue(mockModel),
  models: {
    [User.name]: mockModel,
  },
};

const healthCheckers = ['mongodb', 'redis', 'kafka', 'mongodbRead'].map(
  (name) => ({
    name,
    check: jest.fn().mockResolvedValue(undefined),
  }),
);

describe('AppModule (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    // Define as variáveis em tempo de execução para o ConfigModule não falhar no getOrThrow
    process.env.KAFKA_IMAGES_TOPIC = 'pixpro.images.events';
    process.env.KAFKA_IMAGES_DLQ_TOPIC = 'pixpro.images.dlq';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Injeta a conexão mockada com suporte a modelos
      .overrideProvider(getConnectionToken())
      .useValue(mockMongooseConnection)
      .overrideProvider(getConnectionToken(USERS_READ_CONNECTION))
      .useValue(mockMongooseConnection)
      .overrideProvider(REDIS_CLIENT)
      .useValue({ quit: jest.fn().mockResolvedValue(undefined) })
      // Sobrescreve a model injetada para garantir isolamento em e2e
      .overrideProvider(getModelToken(User.name))
      .useValue(mockModel)
      // Redis e Kafka reais ficam para o teste de integração
      .overrideProvider(DEPENDENCY_CHECKERS)
      .useValue(healthCheckers)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('should be defined', () => {
    expect(app).toBeDefined();
  });

  it('should keep the health routes outside the /api prefix', async () => {
    const live = await request(app.getHttpServer()).get('/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('ok');
    expect(live.body.checks).toEqual({ api: 'up' });

    const ready = await request(app.getHttpServer()).get('/health/ready');
    expect(ready.status).toBe(200);
  });

  it('should report every dependency on GET /health', async () => {
    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.checks).toEqual({
      api: 'up',
      mongodb: 'up',
      mongodbRead: 'up',
      redis: 'up',
      kafka: 'up',
    });
    expect(response.body.timestamp).toEqual(expect.any(String));
  });

  it('requires JWT on image and batch routes under the API prefix', async () => {
    await request(app.getHttpServer()).get('/api/images/test').expect(401);
    await request(app.getHttpServer())
      .get('/api/projects/test/batches')
      .expect(401);
  });

  it('should return 404 for unknown prefixed routes', async () => {
    const response = await request(app.getHttpServer()).get('/api/unknown');

    expect(response.status).toBe(404);
  });

  it('allows a browser to send a Bearer token and read response metadata', async () => {
    const origin = 'http://localhost:4200';
    await request(app.getHttpServer())
      .options('/api/users')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'authorization')
      .expect(204)
      .expect('Access-Control-Allow-Origin', origin)
      .expect('Access-Control-Allow-Headers', 'authorization');

    await request(app.getHttpServer())
      .get('/api/users')
      .set('Origin', origin)
      .expect(401)
      .expect('Access-Control-Allow-Origin', origin)
      .expect('Access-Control-Expose-Headers', 'X-Request-Id,Retry-After');
  });

  it('should return an X-Request-Id header, generated or echoed', async () => {
    const generated = await request(app.getHttpServer()).get('/health/live');
    expect(generated.headers['x-request-id']).toBeTruthy();

    const echoed = await request(app.getHttpServer())
      .get('/health/live')
      .set('X-Request-Id', 'client-id-1');
    expect(echoed.headers['x-request-id']).toBe('client-id-1');
  });
});
