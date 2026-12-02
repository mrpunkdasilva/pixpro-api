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
  AUDIT_RETENTION_CONFIG,
  AuditRetentionConfig,
} from './audit-retention.config';
import { AuditLog, AuditLogDocument } from './audit.schema';

export interface AuditRetentionRunSummary {
  deleted: number;
}

@Injectable()
export class AuditRetentionJob
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AuditRetentionJob.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @InjectModel(AuditLog.name)
    private readonly auditModel: Model<AuditLogDocument>,
    @Inject(AUDIT_RETENTION_CONFIG)
    private readonly config: AuditRetentionConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.jobIntervalMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.config.jobIntervalMs);
    this.timer.unref();
    this.logger.log(
      `Job de retenção de auditoria agendado a cada ${this.config.jobIntervalMs} ms`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Remove registros mais antigos que a janela; seguro para execuções repetidas. */
  async runOnce(now: Date = new Date()): Promise<AuditRetentionRunSummary> {
    const cutoff = new Date(
      now.getTime() - this.config.retentionDays * 24 * 60 * 60 * 1000,
    );
    let deleted = 0;

    for (;;) {
      const rows = await this.auditModel
        .find({ createdAt: { $lt: cutoff } }, { _id: 1 })
        .limit(this.config.jobBatchSize)
        .lean()
        .exec();
      if (rows.length === 0) break;

      const result = await this.auditModel.deleteMany({
        _id: { $in: rows.map((row) => row._id) },
        createdAt: { $lt: cutoff },
      });
      const removed = result.deletedCount ?? 0;
      deleted += removed;
      if (removed < rows.length) break;
    }

    if (deleted > 0) {
      this.logger.log(`Auditoria expurgada: ${deleted} registro(s)`);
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
        `Rodada de retenção de auditoria falhou: ${(error as Error).message}`,
      );
    } finally {
      this.running = false;
    }
  }
}
