import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createServer } from 'node:net';
import { LoggerModule } from 'nestjs-pino';
import request from 'supertest';
import { USERS_READ_CONNECTION } from '../users/cqrs/user-projection.schema';
import { HealthModule } from './health.module';

// Integração contra as dependências reais do compose (MongoDB, Redis, Kafka).
//   docker compose up -d
//   HEALTH_INTEGRATION=true npx jest health.integration
// Endpoints vêm de MONGODB_URI, REDIS_HOST/REDIS_PORT e KAFKA_BROKERS, com os
// mesmos nomes do .env. Sem HEALTH_INTEGRATION a suíte é ignorada, para não
// quebrar o pipeline de unitários, que não sobe o compose.
const describeIntegration =
  process.env.HEALTH_INTEGRATION === 'true' ? describe : describe.skip;

const PROBE_TIMEOUT_MS = 3000; // timeout da probe usado na documentação (O1)

function currentEnv() {
  return {
    MONGODB_URI: process.env.MONGODB_URI,
    MONGODB_READ_URI:
      process.env.MONGODB_READ_URI ??
      'mongodb://127.0.0.1:27020/pixpro_read_test',
    REDIS_HOST: process.env.REDIS_HOST ?? '127.0.0.1',
    REDIS_PORT: Number(process.env.REDIS_PORT ?? 6379),
    KAFKA_BROKERS: process.env.KAFKA_BROKERS ?? '127.0.0.1:9092',
    HEALTH_CHECK_TIMEOUT_MS: 1000,
  };
}

// Porta em que ninguém escuta: simula a dependência parada.
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function createApp(
  overrides: Partial<ReturnType<typeof currentEnv>> = {},
) {
  const env = { ...currentEnv(), ...overrides };
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [() => env],
      }),
      LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
      MongooseModule.forRoot(env.MONGODB_URI as string, {
        serverSelectionTimeoutMS: 2000,
      }),
      MongooseModule.forRoot(env.MONGODB_READ_URI, {
        connectionName: USERS_READ_CONNECTION,
        serverSelectionTimeoutMS: 2000,
      }),
      HealthModule,
    ],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  await app.init();
  return app;
}

describeIntegration('Health (integration, real dependencies)', () => {
  let app: NestExpressApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('answers 200 and reports every dependency up', async () => {
    app = await createApp();

    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
    expect(response.body.checks).toEqual({
      api: 'up',
      mongodbRead: 'up',
      mongodb: 'up',
      redis: 'up',
      kafka: 'up',
    });
  });

  it('answers 503 and flags only Redis when Redis is stopped', async () => {
    app = await createApp({ REDIS_PORT: await closedPort() });

    const response = await request(app.getHttpServer()).get('/health/ready');

    expect(response.status).toBe(503);
    expect(response.body.status).toBe('error');
    expect(response.body.checks).toEqual({
      api: 'up',
      mongodbRead: 'up',
      mongodb: 'up',
      redis: 'down',
      kafka: 'up',
    });
  });

  it('answers 503 and flags only Kafka when Kafka is stopped', async () => {
    app = await createApp({
      KAFKA_BROKERS: `127.0.0.1:${await closedPort()}`,
    });

    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(503);
    expect(response.body.checks.kafka).toBe('down');
    expect(response.body.checks.redis).toBe('up');
  });

  it('keeps liveness at 200 even with a dependency stopped', async () => {
    app = await createApp({ REDIS_PORT: await closedPort() });

    const response = await request(app.getHttpServer()).get('/health/live');

    expect(response.status).toBe(200);
    expect(response.body.checks).toEqual({ api: 'up' });
  });

  it('does not expose hosts, connection strings or stack traces', async () => {
    app = await createApp({ REDIS_PORT: await closedPort() });

    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(503);
    expect(response.text).not.toMatch(
      /mongodb:\/\/|127\.0\.0\.1|localhost|ECONNREFUSED|\bat .+\(/,
    );
  });

  it('answers well before the probe timeout, even when a dependency is down', async () => {
    app = await createApp({ REDIS_PORT: await closedPort() });

    const started = Date.now();
    await request(app.getHttpServer()).get('/health');

    expect(Date.now() - started).toBeLessThan(PROBE_TIMEOUT_MS);
  });
});
