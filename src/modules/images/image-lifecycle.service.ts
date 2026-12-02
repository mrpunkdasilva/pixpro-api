import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { EventPublisher } from '../events/event-publisher';
import {
  IMAGE_FAILURE_MESSAGES,
  ImageFailureCode,
} from './enums/image-failure-code.enum';
import { ImageStatus } from './enums/image.status.enum';
import { Image, ImageDocument } from './schemas/image.schema';

export type UploadConfirmationOutcome =
  'confirmed' | 'already_confirmed' | 'processed_variant' | 'unknown_object';

export type ObjectDeletionOutcome =
  | 'expired'
  | 'already_expired'
  | 'deletion_requested'
  | 'processed_variant_cleared'
  | 'unknown_object';

export type ImageLifecycleEventType = 'ImageUploadFailed' | 'ImageExpired';

/**
 * Transições de estado ligadas ao storage (confirmação, ausência, expiração).
 *
 * Toda transição é um updateOne condicional: o filtro descreve o estado de
 * origem, então repetir a mesma chamada (webhook reenviado, job concorrente)
 * não altera nada nem publica o evento duas vezes.
 */
@Injectable()
export class ImageLifecycleService {
  private readonly logger = new Logger(ImageLifecycleService.name);
  private readonly topic: string;

  constructor(
    @InjectModel(Image.name) private readonly imageModel: Model<ImageDocument>,
    private readonly events: EventPublisher,
    config: ConfigService,
  ) {
    this.topic = config.getOrThrow<string>('KAFKA_IMAGES_TOPIC');
  }

  /** Registra que o storage confirmou o objeto original (webhook de upload). */
  async confirmUpload(
    storageKey: string,
    at: Date = new Date(),
  ): Promise<UploadConfirmationOutcome> {
    const result = await this.imageModel
      .updateOne(
        { storageKey, deleted: false, storageConfirmedAt: null },
        { $set: { storageConfirmedAt: at } },
      )
      .exec();
    if (result.modifiedCount > 0) return 'confirmed';

    if (await this.imageModel.exists({ storageKey })) {
      return 'already_confirmed';
    }
    if (await this.imageModel.exists({ processedKey: storageKey })) {
      return 'processed_variant';
    }
    return 'unknown_object';
  }

  /**
   * Trata a remoção de um objeto avisada pelo storage. Remoções pedidas pelo
   * próprio usuário (DELETE /images/:id) são ignoradas; as demais vêm da
   * limpeza de abandonados e marcam a imagem como EXPIRED.
   */
  async handleObjectDeleted(
    storageKey: string,
    at: Date = new Date(),
  ): Promise<ObjectDeletionOutcome> {
    const image = await this.imageModel
      .findOne({ storageKey, deleted: false })
      .exec();

    if (image) {
      if (image.deletionRequestedAt) return 'deletion_requested';
      if (image.status === ImageStatus.EXPIRED) return 'already_expired';

      const expired = await this.transitionToExpired(
        image,
        { status: { $ne: ImageStatus.EXPIRED } },
        ImageFailureCode.OBJECT_DELETED,
        at,
      );
      return expired ? 'expired' : 'already_expired';
    }

    // Só o derivado processado sumiu: o original continua válido, então a
    // galeria volta a usar a URL original em vez de mostrar uma imagem quebrada.
    const result = await this.imageModel
      .updateOne(
        { processedKey: storageKey, deleted: false },
        { $unset: { processedKey: '', processedUrl: '' } },
      )
      .exec();
    return result.matchedCount > 0
      ? 'processed_variant_cleared'
      : 'unknown_object';
  }

  /** Uploads ainda não confirmados pelo storage depois do prazo esperado. */
  findUnconfirmedUploads(
    createdBefore: Date,
    limit: number,
  ): Promise<ImageDocument[]> {
    return this.imageModel
      .find({
        status: ImageStatus.UPLOADED,
        deleted: false,
        deletionRequestedAt: null,
        storageConfirmedAt: null,
        createdAt: { $lt: createdBefore },
      })
      .sort({ createdAt: 1 })
      .limit(limit)
      .exec();
  }

  /** O job encontrou o objeto mesmo sem webhook: apenas registra a confirmação. */
  async markUploadConfirmed(
    imageId: Types.ObjectId,
    at: Date = new Date(),
  ): Promise<boolean> {
    const result = await this.imageModel
      .updateOne(
        { _id: imageId, storageConfirmedAt: null },
        { $set: { storageConfirmedAt: at } },
      )
      .exec();
    return result.modifiedCount > 0;
  }

  /** Marca como FAILED um upload cujo objeto não existe no storage. */
  async markUploadMissing(
    image: ImageDocument,
    at: Date = new Date(),
  ): Promise<boolean> {
    const failureCode = ImageFailureCode.UPLOAD_MISSING;
    const result = await this.imageModel
      .updateOne(
        {
          _id: image._id,
          status: ImageStatus.UPLOADED,
          deleted: false,
          storageConfirmedAt: null,
        },
        {
          $set: {
            status: ImageStatus.FAILED,
            failureCode,
            failureReason: IMAGE_FAILURE_MESSAGES[failureCode],
            failedAt: at,
          },
        },
      )
      .exec();
    if (result.modifiedCount === 0) return false;

    await this.publish('ImageUploadFailed', image, failureCode, at);
    return true;
  }

  /** Imagens com falha há mais tempo que o TTL e sem nova tentativa. */
  findAbandonedFailures(
    failedBefore: Date,
    limit: number,
  ): Promise<ImageDocument[]> {
    return this.imageModel
      .find({
        status: ImageStatus.FAILED,
        deleted: false,
        deletionRequestedAt: null,
        $or: [
          { failedAt: { $lt: failedBefore } },
          // Falhas anteriores a este campo: usa a última atualização.
          { failedAt: { $exists: false }, updatedAt: { $lt: failedBefore } },
        ],
      })
      .sort({ updatedAt: 1 })
      .limit(limit)
      .exec();
  }

  /**
   * Expira uma imagem abandonada. O estado muda antes de apagar os objetos,
   * assim o webhook de remoção que o storage enviará já a encontra EXPIRED.
   */
  expireAbandoned(
    image: ImageDocument,
    at: Date = new Date(),
  ): Promise<boolean> {
    return this.transitionToExpired(
      image,
      { status: ImageStatus.FAILED },
      ImageFailureCode.ABANDONED,
      at,
    );
  }

  /** Imagens expiradas pela limpeza cujos objetos ainda não foram apagados. */
  findPendingPurges(limit: number): Promise<ImageDocument[]> {
    return this.imageModel
      .find({
        status: ImageStatus.EXPIRED,
        failureCode: ImageFailureCode.ABANDONED,
        deleted: false,
        storagePurgedAt: null,
      })
      .sort({ expiredAt: 1 })
      .limit(limit)
      .exec();
  }

  /** Registra que os objetos da imagem expirada foram removidos do storage. */
  async markPurged(
    imageId: Types.ObjectId,
    at: Date = new Date(),
  ): Promise<void> {
    await this.imageModel
      .updateOne(
        { _id: imageId, storagePurgedAt: null },
        {
          $set: { storagePurgedAt: at },
          $unset: { processedKey: '', processedUrl: '' },
        },
      )
      .exec();
  }

  private async transitionToExpired(
    image: ImageDocument,
    sourceState: Record<string, unknown>,
    failureCode: ImageFailureCode,
    at: Date,
  ): Promise<boolean> {
    const result = await this.imageModel
      .updateOne(
        {
          _id: image._id,
          deleted: false,
          deletionRequestedAt: null,
          ...sourceState,
        },
        {
          $set: {
            status: ImageStatus.EXPIRED,
            failureCode,
            failureReason: IMAGE_FAILURE_MESSAGES[failureCode],
            expiredAt: at,
          },
        },
      )
      .exec();
    if (result.modifiedCount === 0) return false;

    await this.publish('ImageExpired', image, failureCode, at);
    return true;
  }

  // A notificação é complementar ao estado persistido: falhar ao publicar não
  // desfaz a transição, a galeria continua mostrando o estado correto.
  private async publish(
    type: ImageLifecycleEventType,
    image: ImageDocument,
    failureCode: ImageFailureCode,
    at: Date,
  ): Promise<void> {
    try {
      await this.events.publish(this.topic, {
        eventId: randomUUID(),
        version: 1,
        type,
        occurredAt: at.toISOString(),
        payload: {
          imageId: String(image._id),
          ownerId: String(image.ownerId),
          projectId: image.projectId ? String(image.projectId) : null,
          batchId: image.batchId ? String(image.batchId) : null,
          storageKey: image.storageKey,
          failureCode,
          failureReason: IMAGE_FAILURE_MESSAGES[failureCode],
        },
      });
    } catch (error) {
      this.logger.warn(
        `Falha ao publicar ${type} da imagem ${String(image._id)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
