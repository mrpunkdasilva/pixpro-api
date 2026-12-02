import { InvalidStorageKeyError } from './errors/storage.errors';

const KEY_SEPARATOR = '/';
const FORBIDDEN_SEGMENTS = new Set(['', '.', '..']);
const FORBIDDEN_CHARACTERS = ['\0', '\\', ':'];

// Chaves são caminhos relativos com '/'. Rejeitar tudo que possa sair do
// diretório base vale para qualquer provider, não só para o local.
/** Rejeita chaves que não possam ser usadas com segurança como identificadores de objeto. */
export function assertSafeStorageKey(storageKey: string): void {
  const hasForbiddenCharacter = FORBIDDEN_CHARACTERS.some((character) =>
    storageKey.includes(character),
  );
  const hasForbiddenSegment = storageKey
    .split(KEY_SEPARATOR)
    .some((segment) => FORBIDDEN_SEGMENTS.has(segment));

  if (hasForbiddenCharacter || hasForbiddenSegment) {
    throw new InvalidStorageKeyError(storageKey);
  }
}
