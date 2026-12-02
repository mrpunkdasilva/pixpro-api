import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const API_ROOT = join(__dirname, '..');
const BOOT_TIMEOUT_MS = 90_000;
const EXPECTED_MESSAGE =
  'STORAGE_PROVIDER "cloudinary" requires CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET to be set';

// Processo filho com ambiente próprio: o ConfigModule valida o ambiente quando
// o AppModule é carregado, antes de qualquer conexão com Mongo, Redis ou Kafka.
function bootApiWith(env: Record<string, string>) {
  return spawnSync(
    process.execPath,
    [
      '-r',
      'ts-node/register/transpile-only',
      '-r',
      'tsconfig-paths/register',
      'src/main.ts',
    ],
    {
      cwd: API_ROOT,
      encoding: 'utf8',
      timeout: BOOT_TIMEOUT_MS,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/pixpro-e2e',
        JWT_SECRET: 'e2e-secret-key-min-32-characters-long',
        JWT_REFRESH_SECRET: 'e2e-refresh-secret-min-32-characters',
        CLOUDINARY_CLOUD_NAME: '',
        CLOUDINARY_API_KEY: '',
        CLOUDINARY_API_SECRET: '',
        ...env,
      },
    },
  );
}

describe('Storage configuration failure (real process)', () => {
  it(
    'refuses to start with STORAGE_PROVIDER=cloudinary and no credentials',
    () => {
      const result = bootApiWith({ STORAGE_PROVIDER: 'cloudinary' });

      expect(result.status).not.toBe(0);
      expect(result.status).not.toBeNull();
      expect(result.stderr).toContain(EXPECTED_MESSAGE);
    },
    BOOT_TIMEOUT_MS + 5_000,
  );

  it(
    'refuses to start in production with no provider and no credentials',
    () => {
      const result = bootApiWith({
        NODE_ENV: 'production',
        STORAGE_PROVIDER: '',
      });

      expect(result.status).not.toBe(0);
      expect(result.status).not.toBeNull();
      expect(result.stderr).toContain(EXPECTED_MESSAGE);
    },
    BOOT_TIMEOUT_MS + 5_000,
  );
});
