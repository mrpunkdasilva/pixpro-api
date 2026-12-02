import { v2 as cloudinary } from 'cloudinary';
import { CircuitBreakerRegistry } from '../processing/circuit-breaker';
import { CloudinaryStorageProvider } from './cloudinary-storage.provider';
import { LocalStorageProvider } from './local-storage.provider';
import { CloudinaryCredentials, StorageConfig } from './storage-config';
import { StorageProvider } from './storage-provider.interface';
import { STORAGE_PROVIDER_NAMES } from './storage.constants';

// O SDK mantém a configuração global; este é o único lugar que a define.
function configureCloudinarySdk({
  cloudName,
  apiKey,
  apiSecret,
}: CloudinaryCredentials) {
  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });
  return cloudinary;
}

// Único ponto que conhece as implementações concretas. Um novo provider entra
// aqui e em storage-config.ts, sem mexer nos consumidores.
/** Instancia o provider selecionado e configura o SDK Cloudinary quando necessário. */
export function createStorageProvider(
  config: StorageConfig,
  circuitBreakers: CircuitBreakerRegistry,
): StorageProvider {
  switch (config.provider) {
    case STORAGE_PROVIDER_NAMES.LOCAL:
      return new LocalStorageProvider(config.localDir);
    case STORAGE_PROVIDER_NAMES.CLOUDINARY:
      return new CloudinaryStorageProvider(
        configureCloudinarySdk(config.credentials),
        circuitBreakers,
        (url, init) => fetch(url, init),
      );
  }
}
