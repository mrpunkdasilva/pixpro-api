import * as Joi from 'joi';
import {
  describeMissingCloudinaryCredentials,
  findMissingCloudinaryCredentials,
  resolveStorageProviderName,
} from '../../storage/storage-config';
import {
  DEFAULT_STORAGE_LOCAL_DIR,
  STORAGE_PROVIDER_NAMES,
} from '../../storage/storage.constants';

/** Valida variáveis de ambiente e exige credenciais quando Cloudinary for escolhido. */
export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'staging', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  TLS_CERT_PATH: Joi.string().default('./certs/cert.pem'),
  TLS_KEY_PATH: Joi.string().default('./certs/key.pem'),
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent')
    .default('info'),
  LOG_PRETTY: Joi.boolean().optional(),
  LOG_FILE: Joi.string().allow('').optional(),
  CORS_ORIGIN: Joi.string().default('http://localhost:4200'),
  LOCAL_PASSWORD_RESET_INBOX: Joi.string().trim(),

  // Segurança do WebSocket. Ausentes: defaults derivados de NODE_ENV (ver
  // resolveWsSecurityConfig); em produção exigem auth, origem e mensagens estritas.
  WS_REQUIRE_AUTH: Joi.boolean().optional(),
  WS_ALLOW_MISSING_ORIGIN: Joi.boolean().optional(),
  WS_STRICT_MESSAGES: Joi.boolean().optional(),
  WS_MAX_CONNECTIONS: Joi.number().integer().min(1).default(1000),
  WS_MAX_CONNECTIONS_PER_IP: Joi.number().integer().min(1).default(5),
  WS_CONNECTION_RATE_LIMIT: Joi.number().integer().min(1).default(10),
  WS_CONNECTION_RATE_WINDOW_MS: Joi.number().integer().min(1000).default(60000),
  WS_HEARTBEAT_INTERVAL_MS: Joi.number().integer().min(1000).default(30000),
  WS_IDLE_TIMEOUT_MS: Joi.number().integer().min(1000).default(120000),
  WS_MAX_PAYLOAD_BYTES: Joi.number().integer().min(1024).default(1048576),
  TLS_MIN_VERSION: Joi.string().valid('TLSv1.2', 'TLSv1.3').default('TLSv1.2'),

  MONGODB_URI: Joi.string()
    .uri({ scheme: ['mongodb', 'mongodb+srv'] })
    .required(),

  MONGODB_READ_URI: Joi.string()
    .uri({ scheme: ['mongodb', 'mongodb+srv'] })
    .default('mongodb://localhost:27020/pixpro_read'),
  KAFKA_USERS_TOPIC: Joi.string().default('pixpro.users.events'),
  KAFKA_USERS_DLQ_TOPIC: Joi.string().default('pixpro.users.dlq'),
  KAFKA_USERS_GROUP_ID: Joi.string().default('pixpro-users-projection'),

  REDIS_HOST: Joi.string().default('localhost'),
  REDIS_PORT: Joi.number().port().default(6379),

  KAFKA_IMAGES_TOPIC: Joi.string().default('pixpro.images.events'),
  KAFKA_IMAGES_DLQ_TOPIC: Joi.string().default('pixpro.images.dlq'),
  KAFKA_BROKERS: Joi.string().default('localhost:9094'),
  KAFKA_CLIENT_ID: Joi.string().default('pixpro-api'),
  KAFKA_GROUP_ID: Joi.string().default('pixpro-processing'),
  KAFKA_PROCESSING_TOPIC: Joi.string().default('pixpro.processing.events'),
  KAFKA_DLQ_TOPIC: Joi.string().default('pixpro.processing.dlq'),
  KAFKA_NOTIFICATIONS_TOPIC: Joi.string().default(
    'pixpro.notifications.events',
  ),

  HEALTH_CHECK_TIMEOUT_MS: Joi.number()
    .integer()
    .min(100)
    .max(10000)
    .default(1000),

  JWT_SECRET: Joi.string().min(16).required(),
  JWT_EXPIRES_IN: Joi.string().default('15m'),
  JWT_REFRESH_SECRET: Joi.string().min(16).required(),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('7d'),
  // Custo do bcrypt (padrão 12; os testes usam 4).
  BCRYPT_COST: Joi.number().integer().min(4).max(15).default(12),
  ADMIN_EMAIL: Joi.string()
    .trim()
    .lowercase()
    .email({ tlds: { allow: false } })
    .max(255),
  ADMIN_PASSWORD: Joi.string().min(8).max(72, 'utf8'),

  // Sem valor: local fora de produção, cloudinary em produção.
  STORAGE_PROVIDER: Joi.string()
    .valid(...Object.values(STORAGE_PROVIDER_NAMES))
    .allow('')
    .optional(),
  STORAGE_LOCAL_DIR: Joi.string().default(DEFAULT_STORAGE_LOCAL_DIR),
  CLOUDINARY_CLOUD_NAME: Joi.string().allow('').optional(),
  CLOUDINARY_API_KEY: Joi.string().allow('').optional(),
  CLOUDINARY_API_SECRET: Joi.string().allow('').optional(),

  // Webhooks de storage (US-048). Sem segredo próprio usa CLOUDINARY_API_SECRET;
  // sem nenhum dos dois, todo webhook é rejeitado com 401.
  STORAGE_WEBHOOK_SECRET: Joi.string().allow('').optional(),
  STORAGE_WEBHOOK_SIGNATURE_ALGORITHM: Joi.string()
    .valid('sha1', 'sha256')
    .default('sha1'),
  STORAGE_WEBHOOK_TOLERANCE_SECONDS: Joi.number()
    .integer()
    .min(60)
    .default(7200),
  // Job de expiração: prazo de confirmação do upload, TTL de falhas
  // abandonadas e intervalo de execução (0 desliga o agendamento).
  UPLOAD_CONFIRMATION_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .default(600000),
  ABANDONED_IMAGE_TTL_MS: Joi.number().integer().min(60000).default(604800000),
  IMAGE_LIFECYCLE_JOB_INTERVAL_MS: Joi.number()
    .integer()
    .min(0)
    .default(300000),
  IMAGE_LIFECYCLE_JOB_BATCH_SIZE: Joi.number()
    .integer()
    .min(1)
    .max(1000)
    .default(100),

  // Retenção da trilha de auditoria (US-088): 90 dias por padrão.
  AUDIT_RETENTION_DAYS: Joi.number().integer().min(1).default(90),
  AUDIT_RETENTION_JOB_INTERVAL_MS: Joi.number()
    .integer()
    .min(0)
    .default(86400000),
  AUDIT_RETENTION_JOB_BATCH_SIZE: Joi.number()
    .integer()
    .min(1)
    .max(1000)
    .default(100),

  // Retenção das notificações (US-070): 30 dias por padrão.
  NOTIFICATION_RETENTION_DAYS: Joi.number().integer().min(1).default(30),
  NOTIFICATION_RETENTION_JOB_INTERVAL_MS: Joi.number()
    .integer()
    .min(0)
    .default(86400000),
  NOTIFICATION_RETENTION_JOB_BATCH_SIZE: Joi.number()
    .integer()
    .min(1)
    .max(1000)
    .default(100),

  AI_PROVIDER_URL: Joi.string().uri().optional(),
  AI_PROVIDER_KEY: Joi.string().optional(),
  AI_MODEL_CATALOGUE: Joi.string().default('[]'),
})
  .custom((env: Record<string, string | undefined>, helpers) => {
    if (resolveStorageProviderName(env) !== STORAGE_PROVIDER_NAMES.CLOUDINARY) {
      return env;
    }
    const missingKeys = findMissingCloudinaryCredentials(env);
    return missingKeys.length === 0
      ? env
      : helpers.message({
          custom: describeMissingCloudinaryCredentials(missingKeys),
        });
  })
  .and('ADMIN_EMAIL', 'ADMIN_PASSWORD');
