// Verificação de segurança do servidor WebSocket (WSS).
// Simula ataques básicos (sem token, mensagens inválidas, excesso de conexões
// e de tentativas) contra o WssServer compilado, imprimindo o resultado de cada
// cenário para servir de evidência da Atividade 2.
//
// Uso: npm run test:ws-security
const { createServer } = require('node:http');
const { ConfigService } = require('@nestjs/config');
const { JwtService } = require('@nestjs/jwt');
const WebSocket = require('ws');

const { WssServer } = require('../dist/modules/websocket/wss.server');
const {
  WsAuthService,
} = require('../dist/modules/websocket/ws-auth.service');
const {
  WsConnectionRegistry,
} = require('../dist/modules/websocket/ws-connection-registry');
const {
  WsMessageValidator,
} = require('../dist/modules/websocket/ws-message-validator');
const {
  WsMetricsService,
} = require('../dist/modules/websocket/ws-metrics.service');
const {
  resolveWsSecurityConfig,
} = require('../dist/modules/websocket/ws-security.config');

const JWT_SECRET = 'security-check-secret-min-32-characters';
const ALLOWED_ORIGIN = 'http://localhost:4200';

let failures = 0;

function check(name, passed, detail) {
  const label = passed ? 'PASS' : 'FAIL';
  if (!passed) failures += 1;
  console.log(`[${label}] ${name}${detail ? ` -> ${detail}` : ''}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startServer(overrides) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();

  const config = new ConfigService({
    NODE_ENV: 'development',
    JWT_SECRET,
    CORS_ORIGIN: ALLOWED_ORIGIN,
    WS_REQUIRE_AUTH: 'true',
    WS_STRICT_MESSAGES: 'true',
    WS_CONNECTION_RATE_LIMIT: '100',
    ...overrides,
  });
  const security = resolveWsSecurityConfig(config);
  const jwt = new JwtService({ secret: JWT_SECRET });
  const metrics = new WsMetricsService();
  const service = new WssServer(
    config,
    { httpAdapter: { getHttpServer: () => server } },
    new WsAuthService(jwt, security, undefined),
    new WsConnectionRegistry(security),
    new WsMessageValidator(),
    metrics,
    security,
  );
  await service.onApplicationBootstrap();

  return {
    port,
    jwt,
    metrics,
    url: `ws://127.0.0.1:${port}/ws`,
    async stop() {
      await service.onApplicationShutdown();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function tokenFor(jwt) {
  return jwt.sign({
    sub: 'user-1',
    email: 'user@example.com',
    roles: ['user'],
    tokenVersion: 0,
  });
}

// Tenta abrir a conexão e resolve com o status HTTP quando o upgrade é recusado.
function connect(url, { protocols = [], origin } = {}) {
  const client = new WebSocket(url, protocols, origin ? { origin } : {});
  return new Promise((resolve, reject) => {
    client.once('open', () => resolve({ client, status: 101 }));
    client.once('unexpected-response', (_request, response) =>
      resolve({ client, status: response.statusCode }),
    );
    client.once('error', reject);
  });
}

function waitForClose(client) {
  return new Promise((resolve) => client.once('close', (code) => resolve(code)));
}

async function scenarioAuth() {
  const server = await startServer();
  try {
    const anonymous = await connect(server.url);
    check(
      'Autenticação: conexão sem token é recusada (401)',
      anonymous.status === 401,
      `status=${anonymous.status}`,
    );
    anonymous.client.terminate();

    const authorized = await connect(server.url, {
      protocols: ['bearer', tokenFor(server.jwt)],
    });
    check(
      'Autenticação: conexão com token válido é aceita (101)',
      authorized.status === 101,
      `status=${authorized.status}`,
    );
    authorized.client.terminate();
  } finally {
    await server.stop();
  }
}

async function scenarioInvalidMessage() {
  const server = await startServer();
  try {
    const { client, status } = await connect(server.url, {
      protocols: ['bearer', tokenFor(server.jwt)],
    });
    check('Validação: conexão autenticada aceita (101)', status === 101);

    const closed = waitForClose(client);
    client.send('this-is-not-json');
    const code = await closed;
    check(
      'Validação: mensagem inválida encerra a conexão (1008)',
      code === 1008,
      `close=${code}`,
    );
    check(
      'Validação: métrica de mensagens inválidas registrada',
      server.metrics.snapshot().invalidMessages >= 1,
    );
  } finally {
    await server.stop();
  }
}

async function scenarioConnectionLimit() {
  const server = await startServer({
    WS_MAX_CONNECTIONS: '3',
    WS_MAX_CONNECTIONS_PER_IP: '100',
    WS_CONNECTION_RATE_LIMIT: '100',
  });
  try {
    const open = [];
    for (let i = 0; i < 3; i += 1) {
      const result = await connect(server.url, {
        protocols: ['bearer', tokenFor(server.jwt)],
      });
      open.push(result.client);
    }
    const overflow = await connect(server.url, {
      protocols: ['bearer', tokenFor(server.jwt)],
    });
    check(
      'DoS: conexão acima do limite global é recusada (503)',
      overflow.status === 503,
      `status=${overflow.status}`,
    );
    overflow.client.terminate();
    for (const client of open) client.terminate();
  } finally {
    await server.stop();
  }
}

async function scenarioRateLimit() {
  const server = await startServer({
    WS_MAX_CONNECTIONS: '100',
    WS_MAX_CONNECTIONS_PER_IP: '100',
    WS_CONNECTION_RATE_LIMIT: '3',
    WS_CONNECTION_RATE_WINDOW_MS: '60000',
  });
  try {
    for (let i = 0; i < 3; i += 1) {
      const result = await connect(server.url, {
        protocols: ['bearer', tokenFor(server.jwt)],
      });
      result.client.terminate();
      await sleep(20);
    }
    const overflow = await connect(server.url, {
      protocols: ['bearer', tokenFor(server.jwt)],
    });
    check(
      'DoS: tentativa acima da taxa permitida é recusada (429)',
      overflow.status === 429,
      `status=${overflow.status}`,
    );
    overflow.client.terminate();
  } finally {
    await server.stop();
  }
}

async function main() {
  await scenarioAuth();
  await scenarioInvalidMessage();
  await scenarioConnectionLimit();
  await scenarioRateLimit();

  console.log('');
  if (failures === 0) {
    console.log('WebSocket security check passed: all scenarios blocked as expected');
  } else {
    console.log(`WebSocket security check failed: ${failures} scenario(s)`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
