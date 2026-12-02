import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { StorageObjectNotFoundError } from './errors/storage.errors';
import { StorageProvider } from './storage-provider.interface';
import { assertSafeStorageKey } from './storage-key';
import { StoredObject, UploadInput } from './storage.types';

const MISSING_FILE_ERROR_CODES = new Set(['ENOENT', 'ENOTDIR']);

/** Persiste objetos no sistema de arquivos local sob um diretório-base resolvido. */
export class LocalStorageProvider implements StorageProvider {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = resolve(baseDir);
  }

  /** Cria diretórios pais recursivamente antes de gravar o conteúdo no disco. */
  async upload({
    storageKey,
    content,
    mimeType,
  }: UploadInput): Promise<StoredObject> {
    const filePath = this.resolveFilePath(storageKey);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
    return { storageKey, mimeType, sizeBytes: content.byteLength };
  }

  /** Lê o arquivo correspondente à chave e converte ausência em erro de domínio. */
  async download(storageKey: string): Promise<Buffer> {
    const filePath = this.resolveFilePath(storageKey);
    try {
      return await readFile(filePath);
    } catch (error) {
      throw this.translateFileError(error, storageKey);
    }
  }

  /** Remove o arquivo da chave e converte ausência em erro de domínio. */
  async delete(storageKey: string): Promise<void> {
    const filePath = this.resolveFilePath(storageKey);
    try {
      await unlink(filePath);
    } catch (error) {
      throw this.translateFileError(error, storageKey);
    }
  }

  /** Indica se existe um arquivo regular para a chave; ausência não é erro. */
  async exists(storageKey: string): Promise<boolean> {
    const filePath = this.resolveFilePath(storageKey);
    try {
      return (await stat(filePath)).isFile();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code && MISSING_FILE_ERROR_CODES.has(code)) return false;
      throw error;
    }
  }

  /** Converte o caminho absoluto do arquivo em uma URL file */
  async getUrl(storageKey: string): Promise<string> {
    return pathToFileURL(this.resolveFilePath(storageKey)).href;
  }

  private resolveFilePath(storageKey: string): string {
    assertSafeStorageKey(storageKey);
    return resolve(this.baseDir, storageKey);
  }

  /** Traduz ENOENT/ENOTDIR do Node.js para ausência do objeto; preserva outros erros. */
  private translateFileError(error: unknown, storageKey: string): unknown {
    const code = (error as NodeJS.ErrnoException).code;
    return code && MISSING_FILE_ERROR_CODES.has(code)
      ? new StorageObjectNotFoundError(storageKey)
      : error;
  }
}
