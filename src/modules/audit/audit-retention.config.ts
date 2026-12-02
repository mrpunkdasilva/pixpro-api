import { ConfigService } from '@nestjs/config';

export const AUDIT_RETENTION_CONFIG = Symbol('AUDIT_RETENTION_CONFIG');

export interface AuditRetentionConfig {
  retentionDays: number;
  jobIntervalMs: number;
  jobBatchSize: number;
}

export const AUDIT_RETENTION_DEFAULTS = {
  retentionDays: 90,
  jobIntervalMs: 24 * 60 * 60 * 1000,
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

export function resolveAuditRetentionConfig(
  config: ConfigService,
): AuditRetentionConfig {
  return {
    retentionDays: Math.max(
      1,
      readNumber(
        config,
        'AUDIT_RETENTION_DAYS',
        AUDIT_RETENTION_DEFAULTS.retentionDays,
      ),
    ),
    jobIntervalMs:
      config.get<string>('NODE_ENV') === 'test'
        ? 0
        : Math.max(
            0,
            readNumber(
              config,
              'AUDIT_RETENTION_JOB_INTERVAL_MS',
              AUDIT_RETENTION_DEFAULTS.jobIntervalMs,
            ),
          ),
    jobBatchSize: Math.max(
      1,
      readNumber(
        config,
        'AUDIT_RETENTION_JOB_BATCH_SIZE',
        AUDIT_RETENTION_DEFAULTS.jobBatchSize,
      ),
    ),
  };
}
