export const STORAGE_PROVIDER_NAMES = {
  LOCAL: 'local',
  CLOUDINARY: 'cloudinary',
} as const;

export type StorageProviderName =
  (typeof STORAGE_PROVIDER_NAMES)[keyof typeof STORAGE_PROVIDER_NAMES];

export const DEFAULT_STORAGE_LOCAL_DIR = './tmp/storage';

export const CLOUDINARY_CIRCUIT_KEY = 'storage:cloudinary';

// 'raw' guarda o public_id exatamente como a storageKey (inclusive a extensão).
// Com 'image' o Cloudinary trata a extensão como formato e a chave não faria
// ida e volta. O processamento de imagem é nosso, não do Cloudinary.
export const CLOUDINARY_RESOURCE_TYPE = 'raw';

export const CLOUDINARY_DESTROY_RESULT_NOT_FOUND = 'not found';
export const CLOUDINARY_DESTROY_RESULT_OK = 'ok';

export const HTTP_STATUS_NOT_FOUND = 404;
