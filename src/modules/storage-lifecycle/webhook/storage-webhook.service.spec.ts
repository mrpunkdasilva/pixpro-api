import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Model } from 'mongoose';
import type { ImageLifecycleService } from '../../images/image-lifecycle.service';
import type { StorageWebhookReceiptDocument } from '../schemas/storage-webhook-receipt.schema';
import {
  STORAGE_LIFECYCLE_DEFAULTS,
  StorageLifecycleConfig,
} from '../storage-lifecycle.config';
import { StorageWebhookService } from './storage-webhook.service';
import { computeStorageWebhookSignature } from './storage-webhook.signature';

const SECRET = 'webhook-secret';

const config: StorageLifecycleConfig = {
  ...STORAGE_LIFECYCLE_DEFAULTS,
  webhookSecret: SECRET,
};

const body = (payload: unknown) => Buffer.from(JSON.stringify(payload));

describe('StorageWebhookService', () => {
  let receiptModel: { create: jest.Mock; deleteOne: jest.Mock };
  let lifecycle: { confirmUpload: jest.Mock; handleObjectDeleted: jest.Mock };
  let service: StorageWebhookService;

  beforeEach(() => {
    receiptModel = {
      create: jest.fn().mockResolvedValue({}),
      deleteOne: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
    };
    lifecycle = {
      confirmUpload: jest.fn().mockResolvedValue('confirmed'),
      handleObjectDeleted: jest.fn().mockResolvedValue('expired'),
    };
    service = new StorageWebhookService(
      receiptModel as unknown as Model<StorageWebhookReceiptDocument>,
      lifecycle as unknown as ImageLifecycleService,
      config,
    );
  });

  describe('verify', () => {
    it('aceita assinatura válida', () => {
      const raw = body({ notification_type: 'upload', public_id: 'a' });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = computeStorageWebhookSignature(
        raw,
        timestamp,
        SECRET,
        'sha1',
      );

      expect(() => service.verify(raw, timestamp, signature)).not.toThrow();
    });

    it('lança 401 para assinatura inválida ou segredo ausente', () => {
      const raw = body({ notification_type: 'upload', public_id: 'a' });
      const timestamp = String(Math.floor(Date.now() / 1000));

      expect(() => service.verify(raw, timestamp, 'deadbeef')).toThrow(
        UnauthorizedException,
      );
      expect(() => service.verify(raw)).toThrow(UnauthorizedException);

      const unconfigured = new StorageWebhookService(
        receiptModel as unknown as Model<StorageWebhookReceiptDocument>,
        lifecycle as unknown as ImageLifecycleService,
        { ...config, webhookSecret: null },
      );
      const signature = computeStorageWebhookSignature(
        raw,
        timestamp,
        SECRET,
        'sha1',
      );
      expect(() => unconfigured.verify(raw, timestamp, signature)).toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('handle', () => {
    it('confirma uploads e registra o recibo pelo hash do corpo', async () => {
      const raw = body({ notification_type: 'upload', public_id: 'a.jpg' });

      await expect(service.handle(raw)).resolves.toEqual({
        status: 'processed',
        notificationType: 'upload',
        results: [
          { kind: 'object.created', storageKey: 'a.jpg', outcome: 'confirmed' },
        ],
      });
      expect(receiptModel.create).toHaveBeenCalledWith({
        _id: createHash('sha256').update(raw).digest('hex'),
        notificationType: 'upload',
      });
    });

    it('trata cada recurso removido', async () => {
      const raw = body({
        notification_type: 'delete',
        resources: [{ public_id: 'a.jpg' }, { public_id: 'b.jpg' }],
      });

      const result = await service.handle(raw);

      expect(lifecycle.handleObjectDeleted).toHaveBeenNthCalledWith(1, 'a.jpg');
      expect(lifecycle.handleObjectDeleted).toHaveBeenNthCalledWith(2, 'b.jpg');
      expect(result.status).toBe('processed');
    });

    it('responde duplicate sem reprocessar quando o recibo já existe', async () => {
      receiptModel.create.mockRejectedValue({ code: 11000 });

      await expect(
        service.handle(body({ notification_type: 'upload', public_id: 'a' })),
      ).resolves.toEqual({
        status: 'duplicate',
        notificationType: 'upload',
        results: [],
      });
      expect(lifecycle.confirmUpload).not.toHaveBeenCalled();
    });

    it('marca como ignored os tipos sem eventos', async () => {
      await expect(
        service.handle(body({ notification_type: 'moderation' })),
      ).resolves.toMatchObject({ status: 'ignored', results: [] });
    });

    it('remove o recibo quando o processamento falha, permitindo retentativa', async () => {
      const failure = new Error('mongo down');
      lifecycle.confirmUpload.mockRejectedValue(failure);

      await expect(
        service.handle(body({ notification_type: 'upload', public_id: 'a' })),
      ).rejects.toBe(failure);
      expect(receiptModel.deleteOne).toHaveBeenCalledTimes(1);
    });

    it('propaga erros inesperados ao gravar o recibo', async () => {
      const failure = new Error('timeout');
      receiptModel.create.mockRejectedValue(failure);

      await expect(
        service.handle(body({ notification_type: 'upload', public_id: 'a' })),
      ).rejects.toBe(failure);
    });

    it('lança 400 para notificação malformada', async () => {
      await expect(service.handle(Buffer.from('nope'))).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(receiptModel.create).not.toHaveBeenCalled();
    });
  });
});
