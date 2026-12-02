import { StorageConfigError } from './errors/storage.errors';
import {
  findMissingCloudinaryCredentials,
  resolveStorageConfig,
  resolveStorageProviderName,
} from './storage-config';
import { DEFAULT_STORAGE_LOCAL_DIR } from './storage.constants';

const CREDENTIALS = {
  CLOUDINARY_CLOUD_NAME: 'cloud',
  CLOUDINARY_API_KEY: 'key',
  CLOUDINARY_API_SECRET: 'secret',
};

describe('resolveStorageProviderName', () => {
  it.each(['development', 'staging', 'test', undefined])(
    'defaults to local when NODE_ENV is %s',
    (nodeEnv) => {
      expect(resolveStorageProviderName({ NODE_ENV: nodeEnv })).toBe('local');
    },
  );

  it('defaults to cloudinary in production', () => {
    expect(resolveStorageProviderName({ NODE_ENV: 'production' })).toBe(
      'cloudinary',
    );
  });

  it('treats an empty STORAGE_PROVIDER as unset', () => {
    expect(
      resolveStorageProviderName({
        NODE_ENV: 'production',
        STORAGE_PROVIDER: ' ',
      }),
    ).toBe('cloudinary');
  });

  it.each(['local', 'cloudinary'])(
    'honors an explicit %s regardless of environment',
    (provider) => {
      expect(
        resolveStorageProviderName({
          NODE_ENV: provider === 'local' ? 'production' : 'development',
          STORAGE_PROVIDER: provider,
        }),
      ).toBe(provider);
    },
  );

  it('rejects unknown providers', () => {
    expect(() =>
      resolveStorageProviderName({ STORAGE_PROVIDER: 's3' }),
    ).toThrow(StorageConfigError);
  });
});

describe('resolveStorageConfig', () => {
  it('uses the configured local directory', () => {
    expect(resolveStorageConfig({ STORAGE_LOCAL_DIR: './data' })).toEqual({
      provider: 'local',
      localDir: './data',
    });
  });

  it('falls back to the default local directory', () => {
    expect(resolveStorageConfig({})).toEqual({
      provider: 'local',
      localDir: DEFAULT_STORAGE_LOCAL_DIR,
    });
  });

  it('builds the cloudinary config from credentials', () => {
    expect(
      resolveStorageConfig({ STORAGE_PROVIDER: 'cloudinary', ...CREDENTIALS }),
    ).toEqual({
      provider: 'cloudinary',
      credentials: { cloudName: 'cloud', apiKey: 'key', apiSecret: 'secret' },
    });
  });

  it('names every missing credential', () => {
    expect(() =>
      resolveStorageConfig({
        NODE_ENV: 'production',
        CLOUDINARY_CLOUD_NAME: 'cloud',
      }),
    ).toThrow(/CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET/);
  });
});

describe('findMissingCloudinaryCredentials', () => {
  it('treats blank values as missing', () => {
    expect(
      findMissingCloudinaryCredentials({
        ...CREDENTIALS,
        CLOUDINARY_API_KEY: '  ',
      }),
    ).toEqual(['CLOUDINARY_API_KEY']);
  });
});
