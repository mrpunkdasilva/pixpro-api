import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeCloudinary } from '../../../test/support/fake-cloudinary';
import { CircuitBreakerRegistry } from '../processing/circuit-breaker';
import { CloudinaryStorageProvider } from './cloudinary-storage.provider';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
} from './errors/storage.errors';
import { LocalStorageProvider } from './local-storage.provider';
import { StorageProvider } from './storage-provider.interface';

interface ProviderHarness {
  provider: StorageProvider;
  dispose: () => Promise<void>;
}

const CONTENT = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]);
const KEY = 'contract/sample.png';
const MIME_TYPE = 'image/png';

// Contrato (LSP): o que vale para StorageProvider vale para toda implementação.
function runStorageProviderContract(
  name: string,
  createHarness: () => Promise<ProviderHarness>,
): void {
  describe(`StorageProvider contract: ${name}`, () => {
    let harness: ProviderHarness;
    let provider: StorageProvider;

    beforeEach(async () => {
      harness = await createHarness();
      provider = harness.provider;
    });

    afterEach(() => harness.dispose());

    it('uploads and returns a reference to the stored object', async () => {
      const stored = await provider.upload({
        storageKey: KEY,
        content: CONTENT,
        mimeType: MIME_TYPE,
      });

      expect(stored).toEqual({
        storageKey: KEY,
        mimeType: MIME_TYPE,
        sizeBytes: CONTENT.byteLength,
      });
    });

    it('downloads exactly the uploaded bytes', async () => {
      await provider.upload({
        storageKey: KEY,
        content: CONTENT,
        mimeType: MIME_TYPE,
      });

      expect((await provider.download(KEY)).equals(CONTENT)).toBe(true);
    });

    it('overwrites an existing key', async () => {
      const replacement = Buffer.from('novo');
      await provider.upload({
        storageKey: KEY,
        content: CONTENT,
        mimeType: MIME_TYPE,
      });
      await provider.upload({
        storageKey: KEY,
        content: replacement,
        mimeType: MIME_TYPE,
      });

      expect((await provider.download(KEY)).equals(replacement)).toBe(true);
    });

    it('returns a non-empty URL that mentions the key', async () => {
      const url = await provider.getUrl(KEY);

      expect(url).toEqual(expect.any(String));
      expect(url).toContain('sample.png');
    });

    it('deletes the object so it can no longer be downloaded', async () => {
      await provider.upload({
        storageKey: KEY,
        content: CONTENT,
        mimeType: MIME_TYPE,
      });

      await provider.delete(KEY);

      await expect(provider.download(KEY)).rejects.toThrow(
        StorageObjectNotFoundError,
      );
    });

    it('throws StorageObjectNotFoundError for a missing object', async () => {
      await expect(provider.download('contract/missing.png')).rejects.toThrow(
        StorageObjectNotFoundError,
      );
      await expect(provider.delete('contract/missing.png')).rejects.toThrow(
        StorageObjectNotFoundError,
      );
    });

    it('reports whether an object exists without downloading it', async () => {
      await expect(provider.exists(KEY)).resolves.toBe(false);

      await provider.upload({
        storageKey: KEY,
        content: CONTENT,
        mimeType: MIME_TYPE,
      });
      await expect(provider.exists(KEY)).resolves.toBe(true);

      await provider.delete(KEY);
      await expect(provider.exists(KEY)).resolves.toBe(false);
    });

    it('rejects path traversal keys', async () => {
      await expect(provider.download('../escape.png')).rejects.toThrow(
        InvalidStorageKeyError,
      );
    });
  });
}

runStorageProviderContract('LocalStorageProvider', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pixpro-contract-'));
  return {
    provider: new LocalStorageProvider(dir),
    dispose: () => rm(dir, { recursive: true, force: true }),
  };
});

runStorageProviderContract('CloudinaryStorageProvider (SDK mocked)', () => {
  const fake = createFakeCloudinary();
  return Promise.resolve({
    provider: new CloudinaryStorageProvider(
      fake.sdk,
      new CircuitBreakerRegistry(),
      fake.fetchResource,
    ),
    dispose: () => Promise.resolve(),
  });
});
