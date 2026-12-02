import { Types } from 'mongoose';
import type { ImageLifecycleService } from '../../images/image-lifecycle.service';
import type { ImageDocument } from '../../images/schemas/image.schema';
import {
  StorageObjectNotFoundError,
  StorageOperationError,
} from '../../storage/errors/storage.errors';
import type { StorageProvider } from '../../storage/storage-provider.interface';
import {
  STORAGE_LIFECYCLE_DEFAULTS,
  StorageLifecycleConfig,
} from '../storage-lifecycle.config';
import { ImageExpirationJob } from './image-expiration.job';

const NOW = new Date('2026-11-22T12:00:00.000Z');

const flushPromises = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

const image = (overrides: Partial<ImageDocument> = {}) =>
  ({
    _id: new Types.ObjectId(),
    storageKey: `originals/${new Types.ObjectId().toString()}.jpg`,
    ...overrides,
  }) as ImageDocument;

describe('ImageExpirationJob', () => {
  let lifecycle: Record<string, jest.Mock>;
  let storage: { exists: jest.Mock; delete: jest.Mock };
  let config: StorageLifecycleConfig;
  let job: ImageExpirationJob;

  beforeEach(() => {
    lifecycle = {
      findUnconfirmedUploads: jest.fn().mockResolvedValue([]),
      markUploadConfirmed: jest.fn().mockResolvedValue(true),
      markUploadMissing: jest.fn().mockResolvedValue(true),
      findAbandonedFailures: jest.fn().mockResolvedValue([]),
      expireAbandoned: jest.fn().mockResolvedValue(true),
      findPendingPurges: jest.fn().mockResolvedValue([]),
      markPurged: jest.fn().mockResolvedValue(undefined),
    };
    storage = {
      exists: jest.fn(),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    config = {
      ...STORAGE_LIFECYCLE_DEFAULTS,
      webhookSecret: 'x',
      uploadConfirmationTimeoutMs: 60_000,
      abandonedImageTtlMs: 3_600_000,
      jobBatchSize: 25,
    };
    job = new ImageExpirationJob(
      lifecycle as unknown as ImageLifecycleService,
      storage as unknown as StorageProvider,
      config,
    );
  });

  afterEach(() => {
    job.onModuleDestroy();
    jest.useRealTimers();
  });

  it('busca uploads e falhas usando os prazos configurados', async () => {
    await job.runOnce(NOW);

    expect(lifecycle.findUnconfirmedUploads).toHaveBeenCalledWith(
      new Date(NOW.getTime() - 60_000),
      25,
    );
    expect(lifecycle.findAbandonedFailures).toHaveBeenCalledWith(
      new Date(NOW.getTime() - 3_600_000),
      25,
    );
    expect(lifecycle.findPendingPurges).toHaveBeenCalledWith(25);
  });

  it('marca como FAILED o upload ausente e confirma o que existe sem webhook', async () => {
    const missing = image();
    const present = image();
    lifecycle.findUnconfirmedUploads.mockResolvedValue([missing, present]);
    storage.exists.mockImplementation((key: string) =>
      Promise.resolve(key === present.storageKey),
    );

    const summary = await job.runOnce(NOW);

    expect(lifecycle.markUploadMissing).toHaveBeenCalledWith(missing, NOW);
    expect(lifecycle.markUploadConfirmed).toHaveBeenCalledWith(
      present._id,
      NOW,
    );
    expect(summary).toMatchObject({ failed: 1, confirmed: 1, errors: 0 });
  });

  it('não marca falha quando o storage está indisponível', async () => {
    lifecycle.findUnconfirmedUploads.mockResolvedValue([image()]);
    storage.exists.mockRejectedValue(new StorageOperationError('exists'));

    const summary = await job.runOnce(NOW);

    expect(lifecycle.markUploadMissing).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ failed: 0, errors: 1 });
  });

  it('não conta transições que outra instância já fez', async () => {
    lifecycle.findUnconfirmedUploads.mockResolvedValue([image(), image()]);
    storage.exists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    lifecycle.markUploadMissing.mockResolvedValue(false);
    lifecycle.markUploadConfirmed.mockResolvedValue(false);
    lifecycle.findAbandonedFailures.mockResolvedValue([image()]);
    lifecycle.expireAbandoned.mockResolvedValue(false);

    await expect(job.runOnce(NOW)).resolves.toMatchObject({
      failed: 0,
      confirmed: 0,
      expired: 0,
    });
  });

  it('expira falhas abandonadas', async () => {
    const abandoned = image();
    lifecycle.findAbandonedFailures.mockResolvedValue([abandoned]);

    const summary = await job.runOnce(NOW);

    expect(lifecycle.expireAbandoned).toHaveBeenCalledWith(abandoned, NOW);
    expect(summary.expired).toBe(1);
  });

  it('remove original e derivado das imagens expiradas, ignorando objetos já ausentes', async () => {
    const expired = image({ processedKey: 'processed/a.webp' });
    lifecycle.findPendingPurges.mockResolvedValue([expired]);
    storage.delete
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new StorageObjectNotFoundError('processed/a.webp'),
      );

    const summary = await job.runOnce(NOW);

    expect(storage.delete).toHaveBeenNthCalledWith(1, expired.storageKey);
    expect(storage.delete).toHaveBeenNthCalledWith(2, 'processed/a.webp');
    expect(lifecycle.markPurged).toHaveBeenCalledWith(expired._id, NOW);
    expect(summary.purged).toBe(1);
  });

  it('deixa a remoção para a próxima rodada quando o storage falha', async () => {
    lifecycle.findPendingPurges.mockResolvedValue([image()]);
    storage.delete.mockRejectedValue(new StorageOperationError('delete'));

    const summary = await job.runOnce(NOW);

    expect(lifecycle.markPurged).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ purged: 0, errors: 1 });
  });

  describe('agendamento', () => {
    it('não agenda quando o intervalo é 0', () => {
      jest.useFakeTimers();
      const spy = jest.spyOn(job, 'runOnce');
      config.jobIntervalMs = 0;

      job.onApplicationBootstrap();
      jest.advanceTimersByTime(60_000);

      expect(spy).not.toHaveBeenCalled();
    });

    it('roda no intervalo, sem sobrepor rodadas e sobrevivendo a erros', async () => {
      jest.useFakeTimers();
      let release!: () => void;
      const spy = jest
        .spyOn(job, 'runOnce')
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = () =>
                resolve({
                  confirmed: 0,
                  failed: 0,
                  expired: 0,
                  purged: 0,
                  errors: 0,
                });
            }),
        )
        .mockRejectedValueOnce(new Error('boom'));
      config.jobIntervalMs = 1000;

      job.onApplicationBootstrap();
      jest.advanceTimersByTime(1000);
      jest.advanceTimersByTime(1000); // rodada anterior ainda em andamento
      expect(spy).toHaveBeenCalledTimes(1);

      release();
      await flushPromises();
      jest.advanceTimersByTime(1000);
      await flushPromises(); // a rodada rejeitada é registrada no log, não derruba o timer
      expect(spy).toHaveBeenCalledTimes(2);

      job.onModuleDestroy();
      jest.advanceTimersByTime(5000);
      expect(spy).toHaveBeenCalledTimes(2);
    });
  });
});
