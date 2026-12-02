import { envValidationSchema } from './env.validation';

const BASE_ENV = {
  MONGODB_URI: 'mongodb://localhost:27017/pixpro',
  JWT_SECRET: 'a-secret-with-at-least-16-chars',
  JWT_REFRESH_SECRET: 'another-secret-with-16-chars',
};

const CLOUDINARY_ENV = {
  CLOUDINARY_CLOUD_NAME: 'cloud',
  CLOUDINARY_API_KEY: 'key',
  CLOUDINARY_API_SECRET: 'secret',
};

const validate = (env: Record<string, string>) =>
  envValidationSchema.validate({ ...BASE_ENV, ...env }, { allowUnknown: true });

describe('envValidationSchema storage rules', () => {
  it('accepts local storage without credentials and applies the default dir', () => {
    const { error, value } = validate({ STORAGE_PROVIDER: 'local' });

    expect(error).toBeUndefined();
    expect(value.STORAGE_LOCAL_DIR).toBe('./tmp/storage');
  });

  it('accepts no storage settings outside production', () => {
    expect(validate({ NODE_ENV: 'development' }).error).toBeUndefined();
  });

  it('uses the default API port and local TLS certificate paths', () => {
    const { error, value } = validate({ NODE_ENV: 'development' });

    expect(error).toBeUndefined();
    expect(value.PORT).toBe(3000);
    expect(value.TLS_CERT_PATH).toBe('./certs/cert.pem');
    expect(value.TLS_KEY_PATH).toBe('./certs/key.pem');
  });

  it('rejects an unknown provider', () => {
    expect(validate({ STORAGE_PROVIDER: 's3' }).error).toBeDefined();
  });

  it('rejects cloudinary without credentials with a clear message', () => {
    const { error } = validate({ STORAGE_PROVIDER: 'cloudinary' });

    expect(error?.message).toBe(
      'STORAGE_PROVIDER "cloudinary" requires CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET to be set',
    );
  });

  it('rejects empty credentials', () => {
    const { error } = validate({
      STORAGE_PROVIDER: 'cloudinary',
      ...CLOUDINARY_ENV,
      CLOUDINARY_API_SECRET: '',
    });

    expect(error?.message).toContain('CLOUDINARY_API_SECRET');
  });

  it('requires credentials in production when the provider is not set', () => {
    const { error } = validate({ NODE_ENV: 'production' });

    expect(error?.message).toContain('requires CLOUDINARY_CLOUD_NAME');
  });

  it('accepts production with credentials', () => {
    expect(
      validate({ NODE_ENV: 'production', ...CLOUDINARY_ENV }).error,
    ).toBeUndefined();
  });

  it('accepts local storage explicitly chosen in production', () => {
    expect(
      validate({ NODE_ENV: 'production', STORAGE_PROVIDER: 'local' }).error,
    ).toBeUndefined();
  });
});
