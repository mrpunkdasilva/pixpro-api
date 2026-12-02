import { ConfigService } from '@nestjs/config';
import { createServer, Server } from 'node:net';
import { Connection } from 'mongoose';
import { KafkaChecker } from './checkers/kafka.checker';
import { MongoChecker } from './checkers/mongo.checker';
import { RedisChecker } from './checkers/redis.checker';
import * as tcpProbeModule from './tcp-probe';
import { tcpProbe } from './tcp-probe';

const TIMEOUT_MS = 300;

function config(values: Record<string, unknown>): ConfigService {
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
  } as unknown as ConfigService;
}

function listen(onConnection: Parameters<typeof createServer>[1]) {
  return new Promise<{ server: Server; port: number }>((resolve) => {
    const server = createServer(onConnection);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        port: typeof address === 'object' && address ? address.port : 0,
      });
    });
  });
}

// Uma porta em que, garantidamente, ninguém escuta.
async function closedPort(): Promise<number> {
  const { server, port } = await listen(() => undefined);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const servers: Server[] = [];
afterAll(() => servers.forEach((s) => s.close()));

async function fakeRedis(reply: string) {
  const { server, port } = await listen((socket) => {
    socket.on('data', () => socket.write(reply));
    socket.on('error', () => undefined);
  });
  servers.push(server);
  return port;
}

describe('MongoChecker', () => {
  const connection = (readyState: number, ping = jest.fn()) =>
    ({
      readyState,
      db: { admin: () => ({ ping }) },
    }) as unknown as Connection;

  it('is up when connected and the ping answers', async () => {
    await expect(
      new MongoChecker(
        connection(1, jest.fn().mockResolvedValue({ ok: 1 })),
      ).check(),
    ).resolves.toBeUndefined();
  });

  it('is down when the connection is not ready', async () => {
    await expect(new MongoChecker(connection(0)).check()).rejects.toThrow(
      'not connected',
    );
  });

  it('is down when the ping fails', async () => {
    const ping = jest.fn().mockRejectedValue(new Error('boom'));
    await expect(new MongoChecker(connection(1, ping)).check()).rejects.toThrow(
      'boom',
    );
  });
});

describe('RedisChecker', () => {
  it('is up when the server answers +PONG', async () => {
    const port = await fakeRedis('+PONG\r\n');
    const checker = new RedisChecker(
      config({ REDIS_HOST: '127.0.0.1', REDIS_PORT: port }),
      TIMEOUT_MS,
    );

    await expect(checker.check()).resolves.toBeUndefined();
  });

  it('is down when nothing is listening', async () => {
    const checker = new RedisChecker(
      config({ REDIS_HOST: '127.0.0.1', REDIS_PORT: await closedPort() }),
      TIMEOUT_MS,
    );

    await expect(checker.check()).rejects.toBeDefined();
  });

  it('is down when the server answers something other than +PONG', async () => {
    const port = await fakeRedis('-ERR nope\r\n');
    const checker = new RedisChecker(
      config({ REDIS_HOST: '127.0.0.1', REDIS_PORT: port }),
      TIMEOUT_MS,
    );

    await expect(checker.check()).rejects.toThrow('unexpected reply');
  });

  it('is down when the server accepts but never answers', async () => {
    const { server, port } = await listen(() => undefined);
    servers.push(server);
    const checker = new RedisChecker(
      config({ REDIS_HOST: '127.0.0.1', REDIS_PORT: port }),
      TIMEOUT_MS,
    );

    await expect(checker.check()).rejects.toThrow('timed out after');
  });
});

describe('KafkaChecker', () => {
  it('is up when a broker accepts connections', async () => {
    const { server, port } = await listen((socket) => socket.end());
    servers.push(server);
    const checker = new KafkaChecker(
      config({ KAFKA_BROKERS: `127.0.0.1:${port}` }),
      TIMEOUT_MS,
    );

    await expect(checker.check()).resolves.toBeUndefined();
  });

  it('is up when at least one of several brokers is reachable', async () => {
    const { server, port } = await listen((socket) => socket.end());
    servers.push(server);
    const checker = new KafkaChecker(
      config({
        KAFKA_BROKERS: `127.0.0.1:${await closedPort()}, 127.0.0.1:${port}`,
      }),
      TIMEOUT_MS,
    );

    await expect(checker.check()).resolves.toBeUndefined();
  });

  it('is down when no broker is reachable', async () => {
    const checker = new KafkaChecker(
      config({ KAFKA_BROKERS: `127.0.0.1:${await closedPort()}` }),
      TIMEOUT_MS,
    );

    await expect(checker.check()).rejects.toBeDefined();
  });

  it('falls back to the default Kafka port when none is given', async () => {
    const probe = jest.spyOn(tcpProbeModule, 'tcpProbe').mockResolvedValue();
    const checker = new KafkaChecker(
      config({ KAFKA_BROKERS: '127.0.0.1' }),
      TIMEOUT_MS,
    );

    await expect(checker.check()).resolves.toBeUndefined();
    expect(probe).toHaveBeenCalledWith(
      { host: '127.0.0.1', port: 9092 },
      { timeoutMs: TIMEOUT_MS },
    );
    probe.mockRestore();
  });

  it('is down when no broker is configured', async () => {
    const checker = new KafkaChecker(
      config({ KAFKA_BROKERS: ' , ' }),
      TIMEOUT_MS,
    );

    await expect(checker.check()).rejects.toThrow('no kafka broker');
  });
});

describe('tcpProbe', () => {
  it('accepts any reply when no validator is given', async () => {
    const { server, port } = await listen((socket) => {
      socket.on('data', () => socket.write('anything'));
      socket.on('error', () => undefined);
    });
    servers.push(server);

    await expect(
      tcpProbe(
        { host: '127.0.0.1', port },
        { send: 'hi', timeoutMs: TIMEOUT_MS },
      ),
    ).resolves.toBeUndefined();
  });
});
