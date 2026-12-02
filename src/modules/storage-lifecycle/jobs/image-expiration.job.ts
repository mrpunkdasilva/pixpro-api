import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ImageLifecycleService } from '../../images/image-lifecycle.service';
import { ImageDocument } from '../../images/schemas/image.schema';
import { StorageObjectNotFoundError } from '../../storage/errors/storage.errors';
import { StorageProvider } from '../../storage/storage-provider.interface';
import { STORAGE_PROVIDER } from '../../storage/storage.tokens';
import {
  STORAGE_LIFECYCLE_CONFIG,
  StorageLifecycleConfig,
} from '../storage-lifecycle.config';

export interface ImageExpirationRunSummary {
  // Uploads sem webhook cujo objeto existe: apenas confirmados.
  confirmed: number;
  // Uploads cujo objeto não existe após o prazo: FAILED.
  failed: number;
  // Falhas abandonadas além do TTL: EXPIRED.
  expired: number;
  // Imagens expiradas cujos objetos foram removidos do storage.
  purged: number;
  errors: number;
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Job periódico de reconciliação com o storage:
 * 1. upload não confirmado após UPLOAD_CONFIRMATION_TIMEOUT_MS → checa o
 *    objeto; ausente → FAILED (UPLOAD_MISSING);
 * 2. FAILED há mais de ABANDONED_IMAGE_TTL_MS → EXPIRED (ABANDONED);
 * 3. EXPIRED pela limpeza → remove original e derivado do storage.
 *
 * As transições são condicionais, então rodar em várias instâncias ao mesmo
 * tempo só gera trabalho repetido, nunca estado inconsistente.
 */
@Injectable()
export class ImageExpirationJob
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ImageExpirationJob.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly lifecycle: ImageLifecycleService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    @Inject(STORAGE_LIFECYCLE_CONFIG)
    private readonly config: StorageLifecycleConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.jobIntervalMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), this.config.jobIntervalMs);
    this.timer.unref();
    this.logger.log(
      `Job de expiração agendado a cada ${this.config.jobIntervalMs} ms`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Executa uma rodada completa; usado pelo agendamento e pelos testes. */
  async runOnce(now: Date = new Date()): Promise<ImageExpirationRunSummary> {
    const summary: ImageExpirationRunSummary = {
      confirmed: 0,
      failed: 0,
      expired: 0,
      purged: 0,
      errors: 0,
    };

    await this.detectMissingUploads(now, summary);
    await this.expireAbandonedFailures(now, summary);
    await this.purgeExpiredObjects(now, summary);

    const changed =
      summary.confirmed + summary.failed + summary.expired + summary.purged;
    if (changed > 0 || summary.errors > 0) {
      this.logger.log(`Rodada de expiração: ${JSON.stringify(summary)}`);
    }
    return summary;
  }

  private async tick(): Promise<void> {
    // Uma rodada lenta não pode se sobrepor à seguinte na mesma instância.
    if (this.running) return;
    this.running = true;
    try {
      await this.runOnce();
    } catch (error) {
      this.logger.error(`Rodada de expiração falhou: ${errorMessage(error)}`);
    } finally {
      this.running = false;
    }
  }

  private async detectMissingUploads(
    now: Date,
    summary: ImageExpirationRunSummary,
  ): Promise<void> {
    const deadline = new Date(
      now.getTime() - this.config.uploadConfirmationTimeoutMs,
    );
    const images = await this.lifecycle.findUnconfirmedUploads(
      deadline,
      this.config.jobBatchSize,
    );

    for (const image of images) {
      let exists: boolean;
      try {
        exists = await this.storage.exists(image.storageKey);
      } catch (error) {
        // Storage indisponível não prova ausência: tenta na próxima rodada.
        summary.errors += 1;
        this.logger.warn(
          `Não foi possível verificar ${image.storageKey}: ${errorMessage(error)}`,
        );
        continue;
      }

      if (exists) {
        if (await this.lifecycle.markUploadConfirmed(image._id, now)) {
          summary.confirmed += 1;
        }
      } else if (await this.lifecycle.markUploadMissing(image, now)) {
        summary.failed += 1;
      }
    }
  }

  private async expireAbandonedFailures(
    now: Date,
    summary: ImageExpirationRunSummary,
  ): Promise<void> {
    const deadline = new Date(now.getTime() - this.config.abandonedImageTtlMs);
    const images = await this.lifecycle.findAbandonedFailures(
      deadline,
      this.config.jobBatchSize,
    );
    for (const image of images) {
      if (await this.lifecycle.expireAbandoned(image, now)) {
        summary.expired += 1;
      }
    }
  }

  private async purgeExpiredObjects(
    now: Date,
    summary: ImageExpirationRunSummary,
  ): Promise<void> {
    const images = await this.lifecycle.findPendingPurges(
      this.config.jobBatchSize,
    );
    for (const image of images) {
      try {
        for (const key of this.storageKeysOf(image)) {
          await this.deleteIgnoringMissing(key);
        }
        await this.lifecycle.markPurged(image._id, now);
        summary.purged += 1;
      } catch (error) {
        summary.errors += 1;
        this.logger.warn(
          `Falha ao remover objetos da imagem ${String(image._id)}: ${errorMessage(error)}`,
        );
      }
    }
  }

  private storageKeysOf(image: ImageDocument): string[] {
    return [...new Set([image.storageKey, image.processedKey])].filter(
      (key): key is string => Boolean(key),
    );
  }

  private async deleteIgnoringMissing(storageKey: string): Promise<void> {
    try {
      await this.storage.delete(storageKey);
    } catch (error) {
      if (!(error instanceof StorageObjectNotFoundError)) throw error;
    }
  }
}
