import { ConfigService } from '@nestjs/config';

export const NOTIFICATION_RETENTION_CONFIG = Symbol(
  'NOTIFICATION_RETENTION_CONFIG',
);

export interface NotificationRetentionConfig {
  retentionDays: number;
  jobIntervalMs: number;
  jobBatchSize: number;
}

export const NOTIFICATION_RETENTION_DEFAULTS = {
  retentionDays: 30,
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

export function resolveNotificationRetentionConfig(
  config: ConfigService,
): NotificationRetentionConfig {
  return {
    retentionDays: Math.max(
      1,
      readNumber(
        config,
        'NOTIFICATION_RETENTION_DAYS',
        NOTIFICATION_RETENTION_DEFAULTS.retentionDays,
      ),
    ),
    jobIntervalMs:
      config.get<string>('NODE_ENV') === 'test'
        ? 0
        : Math.max(
            0,
            readNumber(
              config,
              'NOTIFICATION_RETENTION_JOB_INTERVAL_MS',
              NOTIFICATION_RETENTION_DEFAULTS.jobIntervalMs,
            ),
          ),
    jobBatchSize: Math.max(
      1,
      readNumber(
        config,
        'NOTIFICATION_RETENTION_JOB_BATCH_SIZE',
        NOTIFICATION_RETENTION_DEFAULTS.jobBatchSize,
      ),
    ),
  };
}
