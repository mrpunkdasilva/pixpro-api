import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';
import type { EventPublisher } from '../events/event-publisher';
import {
  IMAGE_FAILURE_MESSAGES,
  ImageFailureCode,
} from './enums/image-failure-code.enum';
import { ImageStatus } from './enums/image.status.enum';
import { ImageLifecycleService } from './image-lifecycle.service';
import { ImageDocument } from './schemas/image.schema';

const TOPIC = 'pixpro.images.events';
const AT = new Date('2026-11-22T12:00:00.000Z');

const execResult = <T>(value: T) => ({
  exec: jest.fn().mockResolvedValue(value),
});

const queryChain = <T>(value: T) => {
  const chain = {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(value),
  };
  return chain;
};

const updated = (modifiedCount: number, matchedCount = modifiedCount) =>
  execResult({ modifiedCount, matchedCount });

const makeImage = (overrides: Partial<ImageDocument> = {}) =>
  ({
    _id: new Types.ObjectId(),
    ownerId: new Types.ObjectId(),
    projectId: new Types.ObjectId(),
    batchId: null,
    storageKey: 'projects/p/batches/b/a.jpg',
    status: ImageStatus.UPLOADED,
    deletionRequestedAt: null,
    ...overrides,
  }) as unknown as ImageDocument;

describe('ImageLifecycleService', () => {
  let imageModel: Record<string, jest.Mock>;
  let events: { publish: jest.Mock };
  let service: ImageLifecycleService;

  beforeEach(() => {
    imageModel = {
      updateOne: jest.fn(),
      exists: jest.fn().mockResolvedValue(null),
      findOne: jest.fn(),
      find: jest.fn(),
    };
    events = { publish: jest.fn().mockResolvedValue(undefined) };
    service = new ImageLifecycleService(
      imageModel as unknown as Model<ImageDocument>,
      events as unknown as EventPublisher,
      new ConfigService({ KAFKA_IMAGES_TOPIC: TOPIC }),
    );
  });

  describe('confirmUpload', () => {
    it('grava storageConfirmedAt apenas quando ainda não confirmado', async () => {
      imageModel.updateOne.mockReturnValue(updated(1));

      await expect(service.confirmUpload('k.jpg', AT)).resolves.toBe(
        'confirmed',
      );
      expect(imageModel.updateOne).toHaveBeenCalledWith(
        { storageKey: 'k.jpg', deleted: false, storageConfirmedAt: null },
        { $set: { storageConfirmedAt: AT } },
      );
    });

    it('é idempotente para webhooks repetidos', async () => {
      imageModel.updateOne.mockReturnValue(updated(0));
      imageModel.exists.mockResolvedValueOnce({ _id: 'x' });

      await expect(service.confirmUpload('k.jpg', AT)).resolves.toBe(
        'already_confirmed',
      );
    });

    it('reconhece o derivado processado e chaves desconhecidas', async () => {
      imageModel.updateOne.mockReturnValue(updated(0));
      imageModel.exists
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ _id: 'x' });
      await expect(service.confirmUpload('processed/a.webp')).resolves.toBe(
        'processed_variant',
      );

      imageModel.exists.mockResolvedValue(null);
      await expect(service.confirmUpload('outra.jpg')).resolves.toBe(
        'unknown_object',
      );
    });
  });

  describe('handleObjectDeleted', () => {
    it('marca como EXPIRED e notifica o fotógrafo', async () => {
      const image = makeImage({ status: ImageStatus.DONE });
      imageModel.findOne.mockReturnValue(execResult(image));
      imageModel.updateOne.mockReturnValue(updated(1));

      await expect(
        service.handleObjectDeleted(image.storageKey, AT),
      ).resolves.toBe('expired');

      expect(imageModel.updateOne).toHaveBeenCalledWith(
        {
          _id: image._id,
          deleted: false,
          deletionRequestedAt: null,
          status: { $ne: ImageStatus.EXPIRED },
        },
        {
          $set: {
            status: ImageStatus.EXPIRED,
            failureCode: ImageFailureCode.OBJECT_DELETED,
            failureReason:
              IMAGE_FAILURE_MESSAGES[ImageFailureCode.OBJECT_DELETED],
            expiredAt: AT,
          },
        },
      );
      expect(events.publish).toHaveBeenCalledWith(
        TOPIC,
        expect.objectContaining({
          type: 'ImageExpired',
          version: 1,
          occurredAt: AT.toISOString(),
          payload: expect.objectContaining({
            imageId: String(image._id),
            ownerId: String(image.ownerId),
            projectId: String(image.projectId),
            batchId: null,
            failureCode: ImageFailureCode.OBJECT_DELETED,
          }),
        }),
      );
    });

    it('não altera imagens já expiradas nem as que o usuário está excluindo', async () => {
      imageModel.findOne.mockReturnValueOnce(
        execResult(makeImage({ status: ImageStatus.EXPIRED })),
      );
      await expect(service.handleObjectDeleted('a')).resolves.toBe(
        'already_expired',
      );

      imageModel.findOne.mockReturnValueOnce(
        execResult(makeImage({ deletionRequestedAt: AT })),
      );
      await expect(service.handleObjectDeleted('a')).resolves.toBe(
        'deletion_requested',
      );

      expect(imageModel.updateOne).not.toHaveBeenCalled();
      expect(events.publish).not.toHaveBeenCalled();
    });

    it('não publica de novo quando outra entrega venceu a corrida', async () => {
      imageModel.findOne.mockReturnValue(execResult(makeImage()));
      imageModel.updateOne.mockReturnValue(updated(0));

      await expect(service.handleObjectDeleted('a')).resolves.toBe(
        'already_expired',
      );
      expect(events.publish).not.toHaveBeenCalled();
    });

    it('limpa apenas o derivado processado quando é ele que some', async () => {
      imageModel.findOne.mockReturnValue(execResult(null));
      imageModel.updateOne.mockReturnValueOnce(updated(1));

      await expect(
        service.handleObjectDeleted('processed/a.webp'),
      ).resolves.toBe('processed_variant_cleared');
      expect(imageModel.updateOne).toHaveBeenCalledWith(
        { processedKey: 'processed/a.webp', deleted: false },
        { $unset: { processedKey: '', processedUrl: '' } },
      );

      imageModel.updateOne.mockReturnValueOnce(updated(0, 0));
      await expect(service.handleObjectDeleted('nada')).resolves.toBe(
        'unknown_object',
      );
    });
  });

  describe('consultas do job', () => {
    it('busca uploads não confirmados mais antigos que o prazo', async () => {
      const chain = queryChain([]);
      imageModel.find.mockReturnValue(chain);

      await service.findUnconfirmedUploads(AT, 50);

      expect(imageModel.find).toHaveBeenCalledWith({
        status: ImageStatus.UPLOADED,
        deleted: false,
        deletionRequestedAt: null,
        storageConfirmedAt: null,
        createdAt: { $lt: AT },
      });
      expect(chain.sort).toHaveBeenCalledWith({ createdAt: 1 });
      expect(chain.limit).toHaveBeenCalledWith(50);
    });

    it('busca falhas abandonadas, inclusive as anteriores a failedAt', async () => {
      imageModel.find.mockReturnValue(queryChain([]));

      await service.findAbandonedFailures(AT, 10);

      expect(imageModel.find).toHaveBeenCalledWith({
        status: ImageStatus.FAILED,
        deleted: false,
        deletionRequestedAt: null,
        $or: [
          { failedAt: { $lt: AT } },
          { failedAt: { $exists: false }, updatedAt: { $lt: AT } },
        ],
      });
    });

    it('busca imagens expiradas pela limpeza ainda com objetos', async () => {
      imageModel.find.mockReturnValue(queryChain([]));

      await service.findPendingPurges(5);

      expect(imageModel.find).toHaveBeenCalledWith({
        status: ImageStatus.EXPIRED,
        failureCode: ImageFailureCode.ABANDONED,
        deleted: false,
        storagePurgedAt: null,
      });
    });
  });

  describe('transições do job', () => {
    it('confirma upload encontrado pelo job', async () => {
      const id = new Types.ObjectId();
      imageModel.updateOne.mockReturnValue(updated(1));

      await expect(service.markUploadConfirmed(id, AT)).resolves.toBe(true);
      expect(imageModel.updateOne).toHaveBeenCalledWith(
        { _id: id, storageConfirmedAt: null },
        { $set: { storageConfirmedAt: AT } },
      );
    });

    it('marca upload ausente como FAILED e publica ImageUploadFailed', async () => {
      const image = makeImage();
      imageModel.updateOne.mockReturnValue(updated(1));

      await expect(service.markUploadMissing(image, AT)).resolves.toBe(true);
      expect(imageModel.updateOne).toHaveBeenCalledWith(
        {
          _id: image._id,
          status: ImageStatus.UPLOADED,
          deleted: false,
          storageConfirmedAt: null,
        },
        {
          $set: {
            status: ImageStatus.FAILED,
            failureCode: ImageFailureCode.UPLOAD_MISSING,
            failureReason:
              IMAGE_FAILURE_MESSAGES[ImageFailureCode.UPLOAD_MISSING],
            failedAt: AT,
          },
        },
      );
      expect(events.publish).toHaveBeenCalledWith(
        TOPIC,
        expect.objectContaining({ type: 'ImageUploadFailed' }),
      );
    });

    it('não publica quando a transição já tinha acontecido', async () => {
      imageModel.updateOne.mockReturnValue(updated(0));

      await expect(service.markUploadMissing(makeImage())).resolves.toBe(false);
      await expect(service.expireAbandoned(makeImage())).resolves.toBe(false);
      expect(events.publish).not.toHaveBeenCalled();
    });

    it('expira apenas a partir de FAILED', async () => {
      const image = makeImage({ status: ImageStatus.FAILED });
      imageModel.updateOne.mockReturnValue(updated(1));

      await expect(service.expireAbandoned(image, AT)).resolves.toBe(true);
      expect(imageModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: image._id, status: ImageStatus.FAILED }),
        {
          $set: expect.objectContaining({
            status: ImageStatus.EXPIRED,
            failureCode: ImageFailureCode.ABANDONED,
            expiredAt: AT,
          }),
        },
      );
    });

    it('registra a remoção dos objetos e limpa o derivado', async () => {
      const id = new Types.ObjectId();
      imageModel.updateOne.mockReturnValue(updated(1));

      await service.markPurged(id, AT);

      expect(imageModel.updateOne).toHaveBeenCalledWith(
        { _id: id, storagePurgedAt: null },
        {
          $set: { storagePurgedAt: AT },
          $unset: { processedKey: '', processedUrl: '' },
        },
      );
    });

    it('mantém a transição mesmo se a publicação do evento falhar', async () => {
      imageModel.updateOne.mockReturnValue(updated(1));
      events.publish.mockRejectedValue(new Error('broker down'));

      await expect(service.markUploadMissing(makeImage())).resolves.toBe(true);
    });
  });
});
