import type { v2 as CloudinaryV2 } from 'cloudinary';
import {
  CircuitBreakerRegistry,
  CircuitOpenError,
} from '../processing/circuit-breaker';
import {
  StorageObjectNotFoundError,
  StorageOperationError,
} from './errors/storage.errors';
import { StorageProvider } from './storage-provider.interface';
import { assertSafeStorageKey } from './storage-key';
import {
  CLOUDINARY_CIRCUIT_KEY,
  CLOUDINARY_DESTROY_RESULT_NOT_FOUND,
  CLOUDINARY_DESTROY_RESULT_OK,
  CLOUDINARY_RESOURCE_TYPE,
  HTTP_STATUS_NOT_FOUND,
} from './storage.constants';
import { StoredObject, UploadInput } from './storage.types';

// Só o recorte do SDK que usamos, para o provider e os testes não dependerem
// da superfície inteira do cloudinary.
export type CloudinarySdk = {
  url: typeof CloudinaryV2.url;
  uploader: Pick<typeof CloudinaryV2.uploader, 'upload_stream' | 'destroy'>;
};

export type FetchResource = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

/** Implementa operações de armazenamento usando os recursos raw do Cloudinary. */
export class CloudinaryStorageProvider implements StorageProvider {
  constructor(
    private readonly sdk: CloudinarySdk,
    private readonly circuitBreakers: CircuitBreakerRegistry,
    private readonly fetchResource: FetchResource,
  ) {}

  /** Envia o conteúdo por stream e devolve os metadados do objeto persistido. */
  async upload(input: UploadInput): Promise<StoredObject> {
    assertSafeStorageKey(input.storageKey);
    await this.callCloudinary('upload', () => this.uploadBuffer(input));
    return {
      storageKey: input.storageKey,
      mimeType: input.mimeType,
      sizeBytes: input.content.byteLength,
    };
  }

  /** Baixa o recurso pela URL segura do Cloudinary e traduz resposta 404 em erro de domínio. */
  async download(storageKey: string): Promise<Buffer> {
    assertSafeStorageKey(storageKey);
    const content = await this.callCloudinary('download', async () => {
      const result = await this.fetchResource(
        this.resolvePublicUrl(storageKey),
      );
      const isMissing = result.status === HTTP_STATUS_NOT_FOUND;
      if (!result.ok && !isMissing) {
        throw new StorageOperationError('download', {
          http_code: result.status,
        });
      }
      return isMissing ? null : Buffer.from(await result.arrayBuffer());
    });

    if (content === null) {
      throw new StorageObjectNotFoundError(storageKey);
    }
    return content;
  }

  /** Consulta a URL do recurso com HEAD: 404 significa ausência, sem baixar o conteúdo. */
  async exists(storageKey: string): Promise<boolean> {
    assertSafeStorageKey(storageKey);
    return this.callCloudinary('exists', async () => {
      const result = await this.fetchResource(
        this.resolvePublicUrl(storageKey),
        { method: 'HEAD' },
      );
      if (result.status === HTTP_STATUS_NOT_FOUND) return false;
      if (!result.ok) throw new StorageOperationError('exists');
      return true;
    });
  }

  /** Remove o recurso via uploader.destroy e interpreta os estados retornados pelo SDK. */
  async delete(storageKey: string): Promise<void> {
    assertSafeStorageKey(storageKey);
    const { result } = await this.callCloudinary('delete', () =>
      this.sdk.uploader.destroy(storageKey, {
        resource_type: CLOUDINARY_RESOURCE_TYPE,
      }),
    );

    if (result === CLOUDINARY_DESTROY_RESULT_NOT_FOUND) {
      throw new StorageObjectNotFoundError(storageKey);
    }
    if (result !== CLOUDINARY_DESTROY_RESULT_OK) {
      throw new StorageOperationError('delete');
    }
  }

  /** Gera a URL pública segura do objeto sem fazer uma chamada de rede. */
  async getUrl(storageKey: string): Promise<string> {
    assertSafeStorageKey(storageKey);
    return this.resolvePublicUrl(storageKey);
  }

  private resolvePublicUrl(storageKey: string): string {
    return this.sdk.url(storageKey, {
      resource_type: CLOUDINARY_RESOURCE_TYPE,
      secure: true,
    });
  }

  private uploadBuffer({ storageKey, content }: UploadInput): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // upload_stream usa callback; o conteúdo só é enviado quando o stream recebe end().
      const stream = this.sdk.uploader.upload_stream(
        {
          public_id: storageKey,
          resource_type: CLOUDINARY_RESOURCE_TYPE,
          overwrite: true,
          unique_filename: false,
          use_filename: false,
        },
        (error) => (error ? reject(error) : resolve()),
      );
      stream.end(content);
    });
  }

  // Resultados "esperados" (404, 'not found') são devolvidos pela operação e
  // traduzidos fora do breaker, para não contarem como falha do circuito.
  private async callCloudinary<T>(
    operationName: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await this.circuitBreakers.execute(
        CLOUDINARY_CIRCUIT_KEY,
        operation,
      );
    } catch (error) {
      if (
        error instanceof CircuitOpenError ||
        error instanceof StorageOperationError
      ) {
        throw error;
      }
      throw new StorageOperationError(operationName, error);
    }
  }
}
