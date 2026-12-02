import type { Params } from 'nestjs-pino';
import type { TransportTargetOptions } from 'pino';
import { getCorrelationId } from './correlation-context';

export const REDACT_CENSOR = '[REDACTED]';

const SENSITIVE_FIELDS = [
  'password',
  'currentPassword',
  'newPassword',
  'passwordHash',
  'token',
  'refreshToken',
  'secret',
  'authorization',
];

export const REDACT_PATHS = [
  ...SENSITIVE_FIELDS,
  ...SENSITIVE_FIELDS.map((f) => `*.${f}`),
  ...SENSITIVE_FIELDS.map((f) => `*.*.${f}`),
  ...SENSITIVE_FIELDS.map((f) => `*.*.*.${f}`),
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  // O token JWT do WSS viaja no subprotocolo; nunca deve ser registrado.
  'req.headers["sec-websocket-protocol"]',
];

export interface LoggingEnv {
  nodeEnv: string;
  level: string;
  pretty: boolean;
  file?: string;
}

/** Monta transportes do Pino; no teste, desativa saída formatada e arquivos. */
export function buildTransport(env: LoggingEnv) {
  if (env.nodeEnv === 'test') return undefined;

  const targets: TransportTargetOptions[] = [
    env.pretty
      ? {
          target: 'pino-pretty',
          level: env.level,
          options: { singleLine: true, colorize: true },
        }
      : {
          target: 'pino/file',
          level: env.level,
          options: { destination: 1 },
        },
  ];

  if (env.file) {
    targets.push({
      target: 'pino/file',
      level: env.level,
      options: { destination: env.file, mkdir: true },
    });
  }

  return { targets };
}

/** Define nível, redação de campos sensíveis e metadados para o nestjs-pino. */
export function buildPinoOptions(env: LoggingEnv): Params['pinoHttp'] {
  return {
    level: env.level,
    base: { service: 'pixpro-api', env: env.nodeEnv },
    redact: { paths: REDACT_PATHS, censor: REDACT_CENSOR },
    // Inclui o correlation ID em toda linha emitida dentro de uma requisição.
    mixin: () => {
      const correlationId = getCorrelationId();
      return correlationId ? { correlationId } : {};
    },
    // A linha de requisição é emitida pelo correlation-id.middleware (uma vez).
    autoLogging: false,
    transport: buildTransport(env),
  };
}
