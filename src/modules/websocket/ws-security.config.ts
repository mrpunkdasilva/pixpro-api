import { ConfigService } from '@nestjs/config';

/** Token de injeção da configuração de segurança do WSS já resolvida. */
export const WS_SECURITY_CONFIG = 'WS_SECURITY_CONFIG';

export interface WsSecurityConfig {
  requireAuth: boolean;
  allowMissingOrigin: boolean;
  strictMessages: boolean;
  allowedOrigins: string[];
  maxConnections: number;
  maxConnectionsPerIp: number;
  connectionRateLimit: number;
  connectionRateWindowMs: number;
  heartbeatIntervalMs: number;
  idleTimeoutMs: number;
  maxPayloadBytes: number;
}

// Aceita valores booleanos ou strings ("true"/"1"/"yes"/"on") vindos do ambiente.
function readBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    return ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase());
  }
  return fallback;
}

function readNumber(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Resolve os controles de segurança do WSS. Em produção, autenticação, origem
 * presente e mensagens estritas são exigidas por padrão; em dev/test ficam
 * desativadas para preservar o fluxo de echo e os testes.
 */
export function resolveWsSecurityConfig(
  config: ConfigService,
): WsSecurityConfig {
  const isProduction = config.get<string>('NODE_ENV') === 'production';
  const allowedOrigins = (config.get<string>('CORS_ORIGIN', '') ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    requireAuth: readBoolean(config.get('WS_REQUIRE_AUTH'), isProduction),
    allowMissingOrigin: readBoolean(
      config.get('WS_ALLOW_MISSING_ORIGIN'),
      !isProduction,
    ),
    strictMessages: readBoolean(config.get('WS_STRICT_MESSAGES'), isProduction),
    allowedOrigins,
    maxConnections: readNumber(config.get('WS_MAX_CONNECTIONS'), 1000),
    maxConnectionsPerIp: readNumber(config.get('WS_MAX_CONNECTIONS_PER_IP'), 5),
    connectionRateLimit: readNumber(config.get('WS_CONNECTION_RATE_LIMIT'), 10),
    connectionRateWindowMs: readNumber(
      config.get('WS_CONNECTION_RATE_WINDOW_MS'),
      60000,
    ),
    heartbeatIntervalMs: readNumber(
      config.get('WS_HEARTBEAT_INTERVAL_MS'),
      30000,
    ),
    idleTimeoutMs: readNumber(config.get('WS_IDLE_TIMEOUT_MS'), 120000),
    maxPayloadBytes: readNumber(config.get('WS_MAX_PAYLOAD_BYTES'), 1048576),
  };
}
