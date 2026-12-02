/** Indica que a chave solicitada não corresponde a um objeto armazenado. */
export class StorageObjectNotFoundError extends Error {
  constructor(readonly storageKey: string) {
    super(`Storage object not found: ${storageKey}`);
    this.name = 'StorageObjectNotFoundError';
  }
}

/** Indica que uma chave viola o formato seguro aceito pelo armazenamento. */
export class InvalidStorageKeyError extends Error {
  constructor(storageKey: string) {
    super(`Invalid storage key: ${JSON.stringify(storageKey)}`);
    this.name = 'InvalidStorageKeyError';
  }
}

// A mensagem é genérica de propósito: o erro original do SDK fica só em `cause`.
/** Encapsula falhas de operações do provider sem expor detalhes do serviço externo. */
export class StorageOperationError extends Error {
  constructor(operation: string, cause?: unknown) {
    super(`Storage operation failed: ${operation}`, { cause });
    this.name = 'StorageOperationError';
  }
}

/** Indica configuração inválida ou incompleta do provider de armazenamento. */
export class StorageConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageConfigError';
  }
}
