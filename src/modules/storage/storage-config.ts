import {
  DEFAULT_STORAGE_LOCAL_DIR,
  STORAGE_PROVIDER_NAMES,
  StorageProviderName,
} from './storage.constants';
import { StorageConfigError } from './errors/storage.errors';

export type StorageEnv = Readonly<Record<string, string | undefined>>;

export type CloudinaryCredentials = {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
};

export type StorageConfig =
  | { provider: typeof STORAGE_PROVIDER_NAMES.LOCAL; localDir: string }
  | {
      provider: typeof STORAGE_PROVIDER_NAMES.CLOUDINARY;
      credentials: CloudinaryCredentials;
    };

const CLOUDINARY_CREDENTIAL_ENV_KEYS = [
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
] as const;

const PRODUCTION_ENVIRONMENT = 'production';

const isStorageProviderName = (value: string): value is StorageProviderName =>
  (Object.values(STORAGE_PROVIDER_NAMES) as string[]).includes(value);

/** Escolhe o provider explícito ou usa Cloudinary em produção e disco local nos demais ambientes. */
export function resolveStorageProviderName(
  env: StorageEnv,
): StorageProviderName {
  const explicitProvider = env.STORAGE_PROVIDER?.trim();

  if (!explicitProvider) {
    return env.NODE_ENV === PRODUCTION_ENVIRONMENT
      ? STORAGE_PROVIDER_NAMES.CLOUDINARY
      : STORAGE_PROVIDER_NAMES.LOCAL;
  }
  if (!isStorageProviderName(explicitProvider)) {
    throw new StorageConfigError(
      `STORAGE_PROVIDER must be one of: ${Object.values(STORAGE_PROVIDER_NAMES).join(', ')}`,
    );
  }
  return explicitProvider;
}

/** Lista credenciais Cloudinary ausentes ou vazias no ambiente informado. */
export function findMissingCloudinaryCredentials(env: StorageEnv): string[] {
  return CLOUDINARY_CREDENTIAL_ENV_KEYS.filter((key) => !env[key]?.trim());
}

/** Formata uma mensagem indicando quais variáveis Cloudinary precisam ser definidas. */
export function describeMissingCloudinaryCredentials(
  missingKeys: string[],
): string {
  return `STORAGE_PROVIDER "${STORAGE_PROVIDER_NAMES.CLOUDINARY}" requires ${missingKeys.join(', ')} to be set`;
}

/** Resolve a configuração completa do provider e falha se faltar configuração obrigatória. */
export function resolveStorageConfig(env: StorageEnv): StorageConfig {
  const provider = resolveStorageProviderName(env);

  if (provider === STORAGE_PROVIDER_NAMES.LOCAL) {
    return {
      provider,
      localDir: env.STORAGE_LOCAL_DIR?.trim() || DEFAULT_STORAGE_LOCAL_DIR,
    };
  }

  const missingKeys = findMissingCloudinaryCredentials(env);
  if (missingKeys.length > 0) {
    throw new StorageConfigError(
      describeMissingCloudinaryCredentials(missingKeys),
    );
  }
  return {
    provider,
    credentials: {
      cloudName: env.CLOUDINARY_CLOUD_NAME as string,
      apiKey: env.CLOUDINARY_API_KEY as string,
      apiSecret: env.CLOUDINARY_API_SECRET as string,
    },
  };
}
