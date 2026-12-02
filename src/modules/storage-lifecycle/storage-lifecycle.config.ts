import { ConfigService } from '@nestjs/config';
import type { SignatureAlgorithm } from './webhook/storage-webhook.signature';

export const STORAGE_LIFECYCLE_CONFIG = Symbol('STORAGE_LIFECYCLE_CONFIG');

export interface StorageLifecycleConfig {
  // Segredo usado na assinatura dos webhooks. null = nenhum webhook é aceito.
  webhookSecret: string | null;
  signatureAlgorithm: SignatureAlgorithm;
  // Idade máxima de X-Cld-Timestamp, contra replay de requisições antigas.
  signatureToleranceSeconds: number;
  // Prazo para o storage confirmar um upload antes de checarmos o objeto.
  uploadConfirmationTimeoutMs: number;
  // Tempo em FAILED sem nova tentativa até a imagem ser considerada abandonada.
  abandonedImageTtlMs: number;
  // Intervalo do job de expiração; 0 desliga o agendamento.
  jobIntervalMs: number;
  jobBatchSize: number;
}

export const STORAGE_LIFECYCLE_DEFAULTS = {
  signatureAlgorithm: 'sha1' as SignatureAlgorithm,
  signatureToleranceSeconds: 7200,
  uploadConfirmationTimeoutMs: 10 * 60 * 1000,
  abandonedImageTtlMs: 7 * 24 * 60 * 60 * 1000,
  jobIntervalMs: 5 * 60 * 1000,
  jobBatchSize: 100,
} as const;

const readNumber = (
  config: ConfigService,
  key: string,
  fallback: number,
): number => {
  const value = Number(config.get<string | number>(key, fallback));
  return Number.isFinite(value) ? value : fallback;
};

/**
 * Lê a configuração validada pelo Joi. O segredo do webhook cai para o
 * CLOUDINARY_API_SECRET, que é quem assina as notificações do Cloudinary.
 * Em testes o job não é agendado: ele é exercitado chamando runOnce().
 */
export function resolveStorageLifecycleConfig(
  config: ConfigService,
): StorageLifecycleConfig {
  const secret =
    config.get<string>('STORAGE_WEBHOOK_SECRET')?.trim() ||
    config.get<string>('CLOUDINARY_API_SECRET')?.trim() ||
    null;
  const algorithm = config.get<string>('STORAGE_WEBHOOK_SIGNATURE_ALGORITHM');
  const isTest = config.get<string>('NODE_ENV') === 'test';

  return {
    webhookSecret: secret,
    signatureAlgorithm:
      algorithm === 'sha256'
        ? 'sha256'
        : STORAGE_LIFECYCLE_DEFAULTS.signatureAlgorithm,
    signatureToleranceSeconds: readNumber(
      config,
      'STORAGE_WEBHOOK_TOLERANCE_SECONDS',
      STORAGE_LIFECYCLE_DEFAULTS.signatureToleranceSeconds,
    ),
    uploadConfirmationTimeoutMs: readNumber(
      config,
      'UPLOAD_CONFIRMATION_TIMEOUT_MS',
      STORAGE_LIFECYCLE_DEFAULTS.uploadConfirmationTimeoutMs,
    ),
    abandonedImageTtlMs: readNumber(
      config,
      'ABANDONED_IMAGE_TTL_MS',
      STORAGE_LIFECYCLE_DEFAULTS.abandonedImageTtlMs,
    ),
    jobIntervalMs: isTest
      ? 0
      : readNumber(
          config,
          'IMAGE_LIFECYCLE_JOB_INTERVAL_MS',
          STORAGE_LIFECYCLE_DEFAULTS.jobIntervalMs,
        ),
    jobBatchSize: readNumber(
      config,
      'IMAGE_LIFECYCLE_JOB_BATCH_SIZE',
      STORAGE_LIFECYCLE_DEFAULTS.jobBatchSize,
    ),
  };
}
