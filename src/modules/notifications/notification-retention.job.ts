import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  NOTIFICATION_RETENTION_CONFIG,
  NotificationRetentionConfig,
} from './notification-retention.config';
import {
  Notification,
  NotificationDocument,
} from './schemas/notification.schema';

export interface NotificationRetentionRunSummary {
  deleted: number;
}

@Injectable()
export class NotificationRetentionJob
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationRetentionJob.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @InjectModel(Notification.name)
    private readonly notificationModel: Model<NotificationDocument>,
    @Inject(NOTIFICATION_RETENTION_CONFIG)
    private readonly config: NotificationRetentionConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.jobIntervalMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.config.jobIntervalMs);
    this.timer.unref();
    this.logger.log(
      `Job de retenção de notificações agendado a cada ${this.config.jobIntervalMs} ms`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Remove notificações fora da janela; seguro para rodar mais de uma vez. */
  async runOnce(
    now: Date = new Date(),
  ): Promise<NotificationRetentionRunSummary> {
    const cutoff = new Date(
      now.getTime() - this.config.retentionDays * 24 * 60 * 60 * 1000,
    );
    let deleted = 0;

    for (;;) {
      const rows = await this.notificationModel
        .find({ createdAt: { $lt: cutoff } }, { _id: 1 })
        .limit(this.config.jobBatchSize)
        .lean()
        .exec();
      if (rows.length === 0) break;

      const result = await this.notificationModel.deleteMany({
        _id: { $in: rows.map((row) => row._id) },
        createdAt: { $lt: cutoff },
      });
      const removed = result.deletedCount ?? 0;
      deleted += removed;
      if (removed < rows.length) break;
    }

    if (deleted > 0) {
      this.logger.log(`Notificações expurgadas: ${deleted} registro(s)`);
    }
    return { deleted };
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.runOnce();
    } catch (error) {
      this.logger.error(
        `Rodada de retenção de notificações falhou: ${(error as Error).message}`,
      );
    } finally {
      this.running = false;
    }
  }
}
