import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envValidationSchema } from '../src/modules/shared/config/env.validation';
import { StorageObjectNotFoundError } from '../src/modules/storage/errors/storage.errors';
import { LocalStorageProvider } from '../src/modules/storage/local-storage.provider';
import { StorageProvider } from '../src/modules/storage/storage-provider.interface';
import { StorageModule } from '../src/modules/storage/storage.module';
import { STORAGE_PROVIDER } from '../src/modules/storage/storage.tokens';

const FIXTURE_PATH = join(__dirname, 'fixtures', 'pixel.png');
const STORAGE_KEY = 'e2e/pixel.png';
const MIME_TYPE = 'image/png';

const hasCloudinaryTestCredentials = Boolean(
  process.env.CLOUDINARY_TEST_CLOUD_NAME &&
  process.env.CLOUDINARY_TEST_API_KEY &&
  process.env.CLOUDINARY_TEST_API_SECRET,
);

const REQUIRED_APP_ENV = {
  MONGODB_URI: 'mongodb://127.0.0.1:27017/pixpro-e2e',
  JWT_SECRET: 'e2e-secret-key-min-32-characters-long',
  JWT_REFRESH_SECRET: 'e2e-refresh-secret-min-32-characters',
};

async function createStorageModule(
  env: Record<string, string>,
): Promise<TestingModule> {
  Object.assign(process.env, REQUIRED_APP_ENV, env);
  return Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        validationSchema: envValidationSchema,
      }),
      StorageModule,
    ],
  }).compile();
}

describe('Storage with the local provider on a real disk (e2e)', () => {
  let storageDir: string;
  let moduleRef: TestingModule;
  let storage: StorageProvider;
  const fixture = () => readFile(FIXTURE_PATH);

  beforeAll(async () => {
    storageDir = await mkdtemp(join(tmpdir(), 'pixpro-e2e-storage-'));
    moduleRef = await createStorageModule({
      NODE_ENV: 'test',
      STORAGE_PROVIDER: 'local',
      STORAGE_LOCAL_DIR: storageDir,
    });
    storage = moduleRef.get<StorageProvider>(STORAGE_PROVIDER);
  });

  afterAll(async () => {
    await moduleRef?.close();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('resolves the local provider through the injection token', () => {
    expect(storage).toBeInstanceOf(LocalStorageProvider);
  });

  it('runs the full lifecycle: upload, download, getUrl, delete', async () => {
    const original = await fixture();
    const diskPath = join(storageDir, STORAGE_KEY);

    const stored = await storage.upload({
      storageKey: STORAGE_KEY,
      content: original,
      mimeType: MIME_TYPE,
    });
    expect(stored.storageKey).toBe(STORAGE_KEY);
    expect(stored.sizeBytes).toBe(original.byteLength);

    expect(existsSync(diskPath)).toBe(true);
    expect((await readFile(diskPath)).equals(original)).toBe(true);

    expect((await storage.download(stored.storageKey)).equals(original)).toBe(
      true,
    );

    const url = new URL(await storage.getUrl(stored.storageKey));
    expect(url.protocol).toBe('file:');
    expect(decodeURIComponent(url.pathname)).toContain(STORAGE_KEY);

    await storage.delete(stored.storageKey);
    expect(existsSync(diskPath)).toBe(false);

    await expect(storage.download(stored.storageKey)).rejects.toThrow(
      StorageObjectNotFoundError,
    );
  });
});

(hasCloudinaryTestCredentials ? describe : describe.skip)(
  'Storage with the cloudinary provider (skipped: CLOUDINARY_TEST_CLOUD_NAME/API_KEY/API_SECRET not set)',
  () => {
    let moduleRef: TestingModule;
    let storage: StorageProvider;
    const cloudinaryKey = `e2e/${Date.now()}-pixel.png`;

    beforeAll(async () => {
      moduleRef = await createStorageModule({
        NODE_ENV: 'test',
        STORAGE_PROVIDER: 'cloudinary',
        CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_TEST_CLOUD_NAME ?? '',
        CLOUDINARY_API_KEY: process.env.CLOUDINARY_TEST_API_KEY ?? '',
        CLOUDINARY_API_SECRET: process.env.CLOUDINARY_TEST_API_SECRET ?? '',
      });
      storage = moduleRef.get<StorageProvider>(STORAGE_PROVIDER);
    });

    afterAll(async () => {
      await storage?.delete(cloudinaryKey).catch(() => undefined);
      await moduleRef?.close();
    });

    it('runs the full lifecycle: upload, download, getUrl, delete', async () => {
      const original = await readFile(FIXTURE_PATH);

      await storage.upload({
        storageKey: cloudinaryKey,
        content: original,
        mimeType: MIME_TYPE,
      });
      expect((await storage.download(cloudinaryKey)).equals(original)).toBe(
        true,
      );
      expect(await storage.getUrl(cloudinaryKey)).toContain(cloudinaryKey);

      await storage.delete(cloudinaryKey);
      await expect(storage.download(cloudinaryKey)).rejects.toThrow(
        StorageObjectNotFoundError,
      );
    });
  },
);
