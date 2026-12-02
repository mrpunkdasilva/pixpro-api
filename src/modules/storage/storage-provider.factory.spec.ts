import { CircuitBreakerRegistry } from '../processing/circuit-breaker';
import { CloudinaryStorageProvider } from './cloudinary-storage.provider';
import { LocalStorageProvider } from './local-storage.provider';
import { createStorageProvider } from './storage-provider.factory';

describe('createStorageProvider', () => {
  const registry = new CircuitBreakerRegistry();

  it('creates the local provider', () => {
    const provider = createStorageProvider(
      { provider: 'local', localDir: './tmp/test' },
      registry,
    );

    expect(provider).toBeInstanceOf(LocalStorageProvider);
  });

  it('creates the cloudinary provider', () => {
    const provider = createStorageProvider(
      {
        provider: 'cloudinary',
        credentials: { cloudName: 'cloud', apiKey: 'key', apiSecret: 'secret' },
      },
      registry,
    );

    expect(provider).toBeInstanceOf(CloudinaryStorageProvider);
  });
});
