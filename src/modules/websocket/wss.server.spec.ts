import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { createServer, Server as HttpServer } from 'http';
import WebSocket from 'ws';
import { UsersService } from '../users/users.service';
import { MetricsService } from '../metrics/metrics.service';
import { WsAuthService } from './ws-auth.service';
import { WsConnectionRegistry } from './ws-connection-registry';
import { WsMessageValidator } from './ws-message-validator';
import { WsMetricsService } from './ws-metrics.service';
import { resolveWsSecurityConfig } from './ws-security.config';
import { WssServer } from './wss.server';

const ALLOWED_ORIGIN = 'http://localhost:4200';
const JWT_SECRET = 'test-secret-key-min-32-characters-long';

interface Harness {
  service: WssServer;
  jwt: JwtService;
  metrics: WsMetricsService;
  registry: WsConnectionRegistry;
  users: { getTokenVersion: jest.Mock };
}

describe('WssServer', () => {
  let server: HttpServer;
  let service: WssServer;
  let jwt: JwtService;
  let metrics: WsMetricsService;
  let registry: WsConnectionRegistry;
  let users: { getTokenVersion: jest.Mock };
  let port: number;
  const metricsService = {
    setWsConnections: jest.fn(),
  } as unknown as MetricsService;

  function validToken(payload: Record<string, unknown> = {}): string {
    return jwt.sign({
      sub: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
      tokenVersion: 0,
      ...payload,
    });
  }

  async function startServer(
    config: Record<string, string> = { NODE_ENV: 'development' },
  ): Promise<Harness> {
    server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('HTTP test server did not bind to a TCP port');
    }
    port = address.port;

    const configService = new ConfigService({
      JWT_SECRET,
      CORS_ORIGIN: ALLOWED_ORIGIN,
      ...config,
    });
    const security = resolveWsSecurityConfig(configService);
    jwt = new JwtService({ secret: JWT_SECRET });
    users = { getTokenVersion: jest.fn().mockResolvedValue(0) };
    const auth = new WsAuthService(
      jwt,
      security,
      users as unknown as UsersService,
    );
    registry = new WsConnectionRegistry(security);
    const validator = new WsMessageValidator();
    metrics = new WsMetricsService(metricsService);
    const httpAdapterHost = {
      httpAdapter: { getHttpServer: () => server },
    } as HttpAdapterHost;

    service = new WssServer(
      configService,
      httpAdapterHost,
      auth,
      registry,
      validator,
      metrics,
      security,
    );
    await service.onApplicationBootstrap();
    return { service, jwt, metrics, registry, users };
  }

  async function stopServer(): Promise<void> {
    if (service) await service.onApplicationShutdown();
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
  }

  function open(
    url: string,
    options: { origin?: string; protocols?: string[] } = {},
  ): WebSocket {
    return new WebSocket(url, options.protocols ?? [], {
      ...(options.origin ? { origin: options.origin } : {}),
    });
  }

  function waitForOpen(client: WebSocket): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      client.once('open', resolve);
      client.once('error', reject);
    });
  }

  function expectRejectedUpgrade(
    url: string,
    options: { origin?: string; protocols?: string[] } = {},
  ): Promise<number> {
    const client = open(url, options);
    return new Promise<number>((resolve, reject) => {
      client.once('unexpected-response', (_request, response) => {
        resolve(response.statusCode ?? 0);
      });
      client.once('error', reject);
    });
  }

  function nextMessage(client: WebSocket): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      client.once('message', (message) => resolve(message.toString()));
      client.once('error', reject);
    });
  }

  afterEach(async () => {
    await stopServer();
  });

  it('does not attach a listener in test mode and tolerates shutdown before initialization', async () => {
    const httpAdapterHost = {
      httpAdapter: { getHttpServer: jest.fn() },
    } as unknown as HttpAdapterHost;
    const configService = new ConfigService({ NODE_ENV: 'test', JWT_SECRET });
    const security = resolveWsSecurityConfig(configService);
    service = new WssServer(
      configService,
      httpAdapterHost,
      new WsAuthService(
        new JwtService({ secret: JWT_SECRET }),
        security,
        undefined,
      ),
      new WsConnectionRegistry(security),
      new WsMessageValidator(),
      new WsMetricsService(metricsService),
      security,
    );

    await service.onApplicationBootstrap();
    await expect(service.onApplicationShutdown()).resolves.toBeUndefined();
    expect(httpAdapterHost.httpAdapter.getHttpServer).not.toHaveBeenCalled();
  });

  it('accepts a connection from the allowed origin and echoes messages', async () => {
    await startServer();
    const client = open(`ws://127.0.0.1:${port}/ws`, {
      origin: ALLOWED_ORIGIN,
    });

    try {
      await waitForOpen(client);
      const echoed = nextMessage(client);
      client.send('hello');
      await expect(echoed).resolves.toBe('hello');
    } finally {
      client.terminate();
    }
  });

  it('allows clients without an Origin header and accepts the endpoint query string', async () => {
    await startServer();
    const client = open(`ws://127.0.0.1:${port}/ws?source=test`);

    try {
      await waitForOpen(client);
      const echoed = nextMessage(client);
      client.send('client without origin');
      await expect(echoed).resolves.toBe('client without origin');
    } finally {
      client.terminate();
    }
  });

  it('rejects paths other than /ws', async () => {
    await startServer();

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/other`),
    ).resolves.toBe(404);
  });

  it('rejects browser connections from an unconfigured origin', async () => {
    await startServer();

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/ws`, {
        origin: 'http://untrusted.example',
      }),
    ).resolves.toBe(403);
  });

  it('supports a comma-separated origin allowlist', async () => {
    await startServer({
      NODE_ENV: 'development',
      CORS_ORIGIN: 'http://a.example, http://b.example',
    });

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/ws`, {
        origin: 'http://c.example',
      }),
    ).resolves.toBe(403);

    const client = open(`ws://127.0.0.1:${port}/ws`, {
      origin: 'http://b.example',
    });
    await waitForOpen(client);
    client.terminate();
  });

  it('rejects missing Origin in production mode', async () => {
    await startServer({ NODE_ENV: 'production' });

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/ws`),
    ).resolves.toBe(403);
  });

  it('requires a valid token when authentication is enabled', async () => {
    await startServer({ NODE_ENV: 'development', WS_REQUIRE_AUTH: 'true' });

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/ws`),
    ).resolves.toBe(401);

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/ws`, {
        protocols: ['bearer', 'not-a-jwt'],
      }),
    ).resolves.toBe(401);

    const client = open(`ws://127.0.0.1:${port}/ws`, {
      protocols: ['bearer', validToken()],
    });
    await waitForOpen(client);
    expect(users.getTokenVersion).toHaveBeenCalledWith('user-1');
    client.terminate();
  });

  it('rejects tokens revoked by a tokenVersion change', async () => {
    await startServer({ NODE_ENV: 'development', WS_REQUIRE_AUTH: 'true' });
    users.getTokenVersion.mockResolvedValue(2);

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/ws`, {
        protocols: ['bearer', validToken({ tokenVersion: 0 })],
      }),
    ).resolves.toBe(401);
  });

  it('enforces the global connection limit', async () => {
    await startServer({
      NODE_ENV: 'development',
      WS_MAX_CONNECTIONS: '1',
      WS_CONNECTION_RATE_LIMIT: '100',
    });

    const first = open(`ws://127.0.0.1:${port}/ws`);
    await waitForOpen(first);

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/ws`),
    ).resolves.toBe(503);

    first.terminate();
  });

  it('enforces the per-IP connection limit', async () => {
    await startServer({
      NODE_ENV: 'development',
      WS_MAX_CONNECTIONS_PER_IP: '1',
      WS_CONNECTION_RATE_LIMIT: '100',
    });

    const first = open(`ws://127.0.0.1:${port}/ws`);
    await waitForOpen(first);

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/ws`),
    ).resolves.toBe(429);

    first.terminate();
  });

  it('rate-limits connection attempts', async () => {
    await startServer({
      NODE_ENV: 'development',
      WS_CONNECTION_RATE_LIMIT: '1',
      WS_CONNECTION_RATE_WINDOW_MS: '60000',
    });

    const first = open(`ws://127.0.0.1:${port}/ws`);
    await waitForOpen(first);

    await expect(
      expectRejectedUpgrade(`ws://127.0.0.1:${port}/ws`),
    ).resolves.toBe(429);

    expect(metrics.snapshot().rateLimited).toBeGreaterThanOrEqual(1);
    first.terminate();
  });

  it('validates messages in strict mode', async () => {
    await startServer({
      NODE_ENV: 'development',
      WS_STRICT_MESSAGES: 'true',
    });

    const client = open(`ws://127.0.0.1:${port}/ws`);
    await waitForOpen(client);

    const pong = nextMessage(client);
    client.send(JSON.stringify({ type: 'ping' }));
    await expect(pong).resolves.toBe(JSON.stringify({ type: 'pong' }));

    const echo = nextMessage(client);
    client.send(JSON.stringify({ type: 'echo', data: 'hi' }));
    await expect(echo).resolves.toBe(
      JSON.stringify({ type: 'echo', data: 'hi' }),
    );

    const error = nextMessage(client);
    const closed = new Promise<number>((resolve) => {
      client.once('close', (code) => resolve(code));
    });
    client.send('not-json');
    await expect(error).resolves.toContain('invalid_json');
    await expect(closed).resolves.toBe(1008);
    expect(metrics.snapshot().invalidMessages).toBeGreaterThanOrEqual(1);
  });

  it('terminates idle connections', async () => {
    await startServer({
      NODE_ENV: 'development',
      WS_IDLE_TIMEOUT_MS: '150',
    });

    const client = open(`ws://127.0.0.1:${port}/ws`);
    await waitForOpen(client);

    await expect(
      new Promise<void>((resolve) => client.once('close', () => resolve())),
    ).resolves.toBeUndefined();
  });

  it('keeps responsive connections alive across heartbeats', async () => {
    await startServer({
      NODE_ENV: 'development',
      WS_HEARTBEAT_INTERVAL_MS: '100',
    });

    const client = open(`ws://127.0.0.1:${port}/ws`);
    await waitForOpen(client);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(client.readyState).toBe(WebSocket.OPEN);
    client.terminate();
  });

  it('tracks metrics for opened and closed connections', async () => {
    await startServer();
    const client = open(`ws://127.0.0.1:${port}/ws`);
    await waitForOpen(client);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(metrics.snapshot().connectionsOpened).toBe(1);
    expect(metrics.snapshot().activeConnections).toBe(1);

    client.terminate();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(metrics.snapshot().connectionsClosed).toBeGreaterThanOrEqual(1);
    expect(metricsService.setWsConnections).toHaveBeenCalledWith(1);
    expect(metricsService.setWsConnections).toHaveBeenCalledWith(0);
  });
});
