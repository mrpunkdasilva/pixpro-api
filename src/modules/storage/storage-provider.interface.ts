import { StoredObject, UploadInput } from './storage.types';

export interface StorageReader {
  download(storageKey: string): Promise<Buffer>;
  getUrl(storageKey: string): Promise<string>;
  // Verifica a existência sem baixar o conteúdo (usado na reconciliação de uploads).
  exists(storageKey: string): Promise<boolean>;
}

export interface StorageWriter {
  upload(input: UploadInput): Promise<StoredObject>;
  delete(storageKey: string): Promise<void>;
}

export interface StorageProvider extends StorageReader, StorageWriter {}
