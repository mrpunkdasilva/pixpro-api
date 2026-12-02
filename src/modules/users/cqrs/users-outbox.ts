import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { KafkaService } from '../../events/kafka.service';
import { User } from '../schemas/user.schema';
import { USERS_KAFKA, UserSnapshot } from './user-projection.schema';

@Injectable()
export class UsersOutbox implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UsersOutbox.name);
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private running?: Promise<void>;
  private retryDelayMs = 1000;

  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @Inject(USERS_KAFKA) private readonly kafka: KafkaService,
    private readonly config: ConfigService,
  ) {}

  // Hook NestJS: inicia o envio periódico, exceto em testes.
  onModuleInit(): void {
    if (this.config.get<string>('NODE_ENV') !== 'test') this.schedule();
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.flush()
        .then(() => {
          this.retryDelayMs = 1000;
        })
        .catch(() => {
          this.retryDelayMs = Math.min(this.retryDelayMs * 2, 30_000);
          this.logger.warn('Users outbox pending; delivery will be retried');
        })
        .finally(() => {
          this.running = undefined;
          this.schedule();
        });
    }, this.retryDelayMs);
    this.timer.unref();
  }

  // Aguarda o lote em andamento para não interromper o envio no encerramento.
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  /** Publica snapshots pendentes e só confirma a revisão que foi enviada. */
  async flush(): Promise<void> {
    // Snapshot mais recente por usuário: memória/lote limitados, sem fila crescente no documento.
    const docs = await this.users
      .find({ projectionPending: true })
      .select(
        'name email status createdAt updatedAt revision deleted projectionCorrelationId',
      )
      .sort({ _id: 1 })
      .limit(100)
      .lean()
      .exec();
    for (const doc of docs) {
      const id = doc._id.toString();
      const payload: UserSnapshot = doc.deleted
        ? { id, revision: doc.revision, deleted: true }
        : {
            id,
            revision: doc.revision,
            deleted: false,
            name: doc.name,
            email: doc.email,
            status: doc.status,
            createdAt: doc.createdAt.toISOString(),
            updatedAt: doc.updatedAt.toISOString(),
          };
      await this.kafka.publishProcessingEvent(
        {
          eventId: `${id}:${doc.revision}`,
          type: 'users.snapshot',
          version: 1,
          occurredAt: doc.updatedAt.toISOString(),
          correlationId: doc.projectionCorrelationId || `${id}:${doc.revision}`,
          payload,
        },
        id,
      );
      // Não apagar a pendência de uma escrita concorrente. ACK antes de limpar.
      await this.users.updateOne(
        { _id: doc._id, revision: doc.revision },
        { $set: { projectionPending: false } },
        { timestamps: false },
      );
    }
  }
}
