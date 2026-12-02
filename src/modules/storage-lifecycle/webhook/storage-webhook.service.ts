import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash } from 'node:crypto';
import {
  ImageLifecycleService,
  ObjectDeletionOutcome,
  UploadConfirmationOutcome,
} from '../../images/image-lifecycle.service';
import {
  STORAGE_LIFECYCLE_CONFIG,
  StorageLifecycleConfig,
} from '../storage-lifecycle.config';
import {
  StorageWebhookReceipt,
  StorageWebhookReceiptDocument,
} from '../schemas/storage-webhook-receipt.schema';
import {
  InvalidStorageNotificationError,
  ParsedStorageNotification,
  parseStorageNotification,
  StorageObjectEventKind,
} from './storage-webhook.parser';
import { verifyStorageWebhookSignature } from './storage-webhook.signature';

const DUPLICATE_KEY_ERROR_CODE = 11000;

export interface StorageWebhookEventResult {
  kind: StorageObjectEventKind;
  storageKey: string;
  outcome: UploadConfirmationOutcome | ObjectDeletionOutcome;
}

export interface StorageWebhookResult {
  status: 'processed' | 'ignored' | 'duplicate';
  notificationType: string;
  results: StorageWebhookEventResult[];
}

const isDuplicateKeyError = (error: unknown): boolean =>
  (error as { code?: number })?.code === DUPLICATE_KEY_ERROR_CODE;

@Injectable()
export class StorageWebhookService {
  private readonly logger = new Logger(StorageWebhookService.name);

  constructor(
    @InjectModel(StorageWebhookReceipt.name)
    private readonly receiptModel: Model<StorageWebhookReceiptDocument>,
    private readonly lifecycle: ImageLifecycleService,
    @Inject(STORAGE_LIFECYCLE_CONFIG)
    private readonly config: StorageLifecycleConfig,
  ) {}

  /** Rejeita com 401 qualquer requisição sem assinatura válida e recente. */
  verify(rawBody: Buffer, timestamp?: string, signature?: string): void {
    const result = verifyStorageWebhookSignature({
      rawBody,
      timestamp,
      signature,
      secret: this.config.webhookSecret,
      algorithm: this.config.signatureAlgorithm,
      toleranceSeconds: this.config.signatureToleranceSeconds,
    });
    if (result.valid) return;

    if (result.reason === 'missing_secret') {
      this.logger.error(
        'Webhook de storage recebido sem segredo configurado (STORAGE_WEBHOOK_SECRET/CLOUDINARY_API_SECRET).',
      );
    } else {
      this.logger.warn(`Webhook de storage rejeitado: ${result.reason}`);
    }
    throw new UnauthorizedException('Assinatura do webhook inválida.');
  }

  /**
   * Processa uma notificação já autenticada. O recibo (hash do corpo) é
   * gravado antes do processamento: um reenvio idêntico vira "duplicate".
   * Se o processamento falhar, o recibo é removido para permitir a retentativa.
   */
  async handle(rawBody: Buffer): Promise<StorageWebhookResult> {
    let notification: ParsedStorageNotification;
    try {
      notification = parseStorageNotification(rawBody);
    } catch (error) {
      if (error instanceof InvalidStorageNotificationError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
    const { notificationType, events } = notification;

    const receiptId = createHash('sha256').update(rawBody).digest('hex');
    if (!(await this.registerReceipt(receiptId, notificationType))) {
      return { status: 'duplicate', notificationType, results: [] };
    }

    try {
      const results: StorageWebhookEventResult[] = [];
      for (const event of events) {
        const outcome =
          event.kind === 'object.created'
            ? await this.lifecycle.confirmUpload(event.storageKey)
            : await this.lifecycle.handleObjectDeleted(event.storageKey);
        results.push({ ...event, outcome });
      }
      return {
        status: events.length > 0 ? 'processed' : 'ignored',
        notificationType,
        results,
      };
    } catch (error) {
      await this.receiptModel.deleteOne({ _id: receiptId }).exec();
      throw error;
    }
  }

  private async registerReceipt(
    receiptId: string,
    notificationType: string,
  ): Promise<boolean> {
    try {
      await this.receiptModel.create({ _id: receiptId, notificationType });
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) return false;
      throw error;
    }
  }
}
