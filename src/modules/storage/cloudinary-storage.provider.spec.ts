import { createFakeCloudinary } from '../../../test/support/fake-cloudinary';
import {
  CircuitBreakerRegistry,
  CircuitOpenError,
} from '../processing/circuit-breaker';
import { CloudinaryStorageProvider } from './cloudinary-storage.provider';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  StorageOperationError,
} from './errors/storage.errors';
import {
  CLOUDINARY_CIRCUIT_KEY,
  CLOUDINARY_RESOURCE_TYPE,
} from './storage.constants';

const CONTENT = Buffer.from('conteudo-de-teste');
const INPUT = {
  storageKey: 'a/file.png',
  content: CONTENT,
  mimeType: 'image/png',
};
const SDK_SECRET_DETAIL = 'invalid api_secret abc123';
// Mesmo limite padrão do CircuitBreaker.
const FAILURES_TO_OPEN_CIRCUIT = 5;

describe('CloudinaryStorageProvider', () => {
  let fake: ReturnType<typeof createFakeCloudinary>;
  let registry: CircuitBreakerRegistry;
  let provider: CloudinaryStorageProvider;

  beforeEach(() => {
    fake = createFakeCloudinary();
    registry = new CircuitBreakerRegistry();
    provider = new CloudinaryStorageProvider(
      fake.sdk,
      registry,
      fake.fetchResource,
    );
  });

  it('uploads with the storage key as public id and returns the reference', async () => {
    const stored = await provider.upload(INPUT);

    expect(stored).toEqual({
      storageKey: INPUT.storageKey,
      mimeType: INPUT.mimeType,
      sizeBytes: CONTENT.byteLength,
    });
    expect(fake.mocks.uploadStream).toHaveBeenCalledWith(
      expect.objectContaining({
        public_id: INPUT.storageKey,
        resource_type: CLOUDINARY_RESOURCE_TYPE,
      }),
      expect.any(Function),
    );
    expect(fake.objects.get(INPUT.storageKey)?.equals(CONTENT)).toBe(true);
  });

  it('downloads the uploaded content', async () => {
    await provider.upload(INPUT);

    expect((await provider.download(INPUT.storageKey)).equals(CONTENT)).toBe(
      true,
    );
  });

  it('returns the public URL built by the SDK', async () => {
    await expect(provider.getUrl(INPUT.storageKey)).resolves.toContain(
      INPUT.storageKey,
    );
  });

  it('deletes an existing object', async () => {
    await provider.upload(INPUT);

    await provider.delete(INPUT.storageKey);

    expect(fake.objects.has(INPUT.storageKey)).toBe(false);
  });

  it('throws StorageObjectNotFoundError for a missing object', async () => {
    await expect(provider.download('missing.png')).rejects.toThrow(
      StorageObjectNotFoundError,
    );
    await expect(provider.delete('missing.png')).rejects.toThrow(
      StorageObjectNotFoundError,
    );
  });

  it('rejects unsafe keys before calling Cloudinary', async () => {
    await expect(
      provider.upload({ ...INPUT, storageKey: '../x' }),
    ).rejects.toThrow(InvalidStorageKeyError);
    await expect(provider.download('../x')).rejects.toThrow(
      InvalidStorageKeyError,
    );
    await expect(provider.delete('../x')).rejects.toThrow(
      InvalidStorageKeyError,
    );
    await expect(provider.getUrl('../x')).rejects.toThrow(
      InvalidStorageKeyError,
    );
    expect(fake.mocks.uploadStream).not.toHaveBeenCalled();
    expect(fake.mocks.destroy).not.toHaveBeenCalled();
    expect(fake.mocks.fetchResource).not.toHaveBeenCalled();
  });

  describe('error translation', () => {
    const expectGenericOperationError = async (
      operation: Promise<unknown>,
      operationName: string,
    ) => {
      const error = await operation.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(StorageOperationError);
      expect((error as Error).message).toBe(
        `Storage operation failed: ${operationName}`,
      );
      expect((error as Error).message).not.toContain(SDK_SECRET_DETAIL);
    };

    it('hides SDK upload errors', async () => {
      fake.mocks.uploadStream.mockImplementationOnce((_options, callback) => {
        const { PassThrough } =
          jest.requireActual<typeof import('node:stream')>('node:stream');
        const stream = new PassThrough();
        stream.on('finish', () => callback({ message: SDK_SECRET_DETAIL }));
        return stream as never;
      });

      await expectGenericOperationError(provider.upload(INPUT), 'upload');
    });

    it('hides SDK delete errors', async () => {
      fake.mocks.destroy.mockRejectedValueOnce(new Error(SDK_SECRET_DETAIL));

      await expectGenericOperationError(provider.delete('a.png'), 'delete');
    });

    it('fails delete on an unexpected SDK result', async () => {
      fake.mocks.destroy.mockResolvedValueOnce({ result: 'error' });

      await expectGenericOperationError(provider.delete('a.png'), 'delete');
    });

    it('hides network errors on download', async () => {
      fake.mocks.fetchResource.mockRejectedValueOnce(
        new Error(SDK_SECRET_DETAIL),
      );

      await expectGenericOperationError(provider.download('a.png'), 'download');
    });

    it('fails download on a server error status', async () => {
      fake.mocks.fetchResource.mockResolvedValueOnce(
        new Response(null, { status: 500 }),
      );

      await expectGenericOperationError(provider.download('a.png'), 'download');
    });

    it('checks existence with a HEAD request', async () => {
      await provider.exists('a.png');

      expect(fake.mocks.fetchResource).toHaveBeenCalledWith(
        expect.stringContaining('a.png'),
        { method: 'HEAD' },
      );
    });

    it('fails exists on a server error status', async () => {
      fake.mocks.fetchResource.mockResolvedValueOnce(
        new Response(null, { status: 503 }),
      );

      await expectGenericOperationError(provider.exists('a.png'), 'exists');
    });
  });

  describe('circuit breaker', () => {
    it('runs every external call through the registry', async () => {
      const execute = jest.spyOn(registry, 'execute');
      await provider.upload(INPUT);
      await provider.download(INPUT.storageKey);
      await provider.delete(INPUT.storageKey);

      expect(execute).toHaveBeenCalledTimes(3);
      expect(
        execute.mock.calls.every(([key]) => key === CLOUDINARY_CIRCUIT_KEY),
      ).toBe(true);
    });

    it('does not count missing objects as circuit failures', async () => {
      for (let attempt = 0; attempt < FAILURES_TO_OPEN_CIRCUIT + 1; attempt++) {
        await expect(provider.download('missing.png')).rejects.toThrow(
          StorageObjectNotFoundError,
        );
      }

      expect(registry.getState(CLOUDINARY_CIRCUIT_KEY)).toBe('closed');
    });

    it('rejects with CircuitOpenError without calling Cloudinary once open', async () => {
      fake.mocks.destroy.mockRejectedValue(new Error(SDK_SECRET_DETAIL));
      for (let attempt = 0; attempt < FAILURES_TO_OPEN_CIRCUIT; attempt++) {
        await provider.delete('a.png').catch(() => undefined);
      }
      fake.mocks.destroy.mockClear();

      await expect(provider.delete('a.png')).rejects.toThrow(CircuitOpenError);
      await expect(provider.download('a.png')).rejects.toThrow(
        CircuitOpenError,
      );
      await expect(provider.upload(INPUT)).rejects.toThrow(CircuitOpenError);
      expect(fake.mocks.destroy).not.toHaveBeenCalled();
      expect(fake.mocks.fetchResource).not.toHaveBeenCalled();
      expect(fake.mocks.uploadStream).not.toHaveBeenCalled();
    });
  });
});
