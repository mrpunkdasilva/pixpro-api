import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
} from './errors/storage.errors';
import { LocalStorageProvider } from './local-storage.provider';

const CONTENT = Buffer.from('conteudo-de-teste');
const MIME_TYPE = 'image/png';

describe('LocalStorageProvider', () => {
  let baseDir: string;
  let provider: LocalStorageProvider;

  beforeEach(async () => {
    baseDir = await mkdtemp(join(tmpdir(), 'pixpro-local-storage-'));
    provider = new LocalStorageProvider(join(baseDir, 'nested', 'root'));
  });

  afterEach(async () => {
    await rm(baseDir, { recursive: true, force: true });
  });

  it('creates the base directory and stores the file on upload', async () => {
    const stored = await provider.upload({
      storageKey: 'a/b/file.png',
      content: CONTENT,
      mimeType: MIME_TYPE,
    });

    expect(stored).toEqual({
      storageKey: 'a/b/file.png',
      mimeType: MIME_TYPE,
      sizeBytes: CONTENT.byteLength,
    });
    const onDisk = await readFile(
      join(baseDir, 'nested', 'root', 'a', 'b', 'file.png'),
    );
    expect(onDisk.equals(CONTENT)).toBe(true);
  });

  it('downloads exactly what was uploaded', async () => {
    await provider.upload({
      storageKey: 'file.png',
      content: CONTENT,
      mimeType: MIME_TYPE,
    });

    const downloaded = await provider.download('file.png');

    expect(downloaded.equals(CONTENT)).toBe(true);
  });

  it('deletes the stored file', async () => {
    await provider.upload({
      storageKey: 'file.png',
      content: CONTENT,
      mimeType: MIME_TYPE,
    });

    await provider.delete('file.png');

    expect(existsSync(join(baseDir, 'nested', 'root', 'file.png'))).toBe(false);
  });

  it('returns a file URL pointing at the stored file', async () => {
    const url = await provider.getUrl('a/file.png');

    expect(fileURLToPath(url)).toBe(
      join(baseDir, 'nested', 'root', 'a', 'file.png'),
    );
  });

  it.each([
    '../escape.png',
    'a/../../escape.png',
    '/etc/passwd',
    'a\\b',
    'a//b',
    '',
  ])('rejects unsafe key %j in every operation', async (storageKey) => {
    const input = { storageKey, content: CONTENT, mimeType: MIME_TYPE };

    await expect(provider.upload(input)).rejects.toThrow(
      InvalidStorageKeyError,
    );
    await expect(provider.download(storageKey)).rejects.toThrow(
      InvalidStorageKeyError,
    );
    await expect(provider.delete(storageKey)).rejects.toThrow(
      InvalidStorageKeyError,
    );
    await expect(provider.getUrl(storageKey)).rejects.toThrow(
      InvalidStorageKeyError,
    );
  });

  it('throws StorageObjectNotFoundError when downloading a missing object', async () => {
    await expect(provider.download('missing.png')).rejects.toThrow(
      StorageObjectNotFoundError,
    );
  });

  it('throws StorageObjectNotFoundError when deleting a missing object', async () => {
    await expect(provider.delete('missing.png')).rejects.toThrow(
      StorageObjectNotFoundError,
    );
  });

  it('keeps unexpected file system errors untouched', async () => {
    await provider.upload({
      storageKey: 'dir/file.png',
      content: CONTENT,
      mimeType: MIME_TYPE,
    });

    await expect(provider.download('dir')).rejects.not.toBeInstanceOf(
      StorageObjectNotFoundError,
    );
  });
});
