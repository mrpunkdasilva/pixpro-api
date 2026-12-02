/* eslint-disable no-console */
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { envValidationSchema } from '../src/modules/shared/config/env.validation';
import { StorageObjectNotFoundError } from '../src/modules/storage/errors/storage.errors';
import { StorageProvider } from '../src/modules/storage/storage-provider.interface';
import { StorageModule } from '../src/modules/storage/storage.module';
import { STORAGE_PROVIDER } from '../src/modules/storage/storage.tokens';

const SMOKE_KEY_PREFIX = 'smoke/';
const MIME_TYPE = 'image/png';
// PNG 1x1 válido.
const SAMPLE_CONTENT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// Mesmo caminho de configuração da aplicação: .env + schema de validação.
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
      validationSchema: envValidationSchema,
    }),
    StorageModule,
  ],
})
class SmokeModule {}

let failed = false;

async function step<T>(
  name: string,
  action: () => Promise<T>,
): Promise<T | undefined> {
  try {
    const result = await action();
    console.log(`OK      ${name}`);
    return result;
  } catch (error) {
    failed = true;
    console.log(`FALHOU  ${name}: ${(error as Error).message}`);
    return undefined;
  }
}

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(SmokeModule, {
    logger: ['error', 'warn', 'log'],
  });
  const storage = app.get<StorageProvider>(STORAGE_PROVIDER);
  const storageKey = `${SMOKE_KEY_PREFIX}${randomUUID()}.png`;
  let uploaded = false;

  try {
    uploaded = Boolean(
      await step(`upload ${storageKey}`, () =>
        storage.upload({
          storageKey,
          content: SAMPLE_CONTENT,
          mimeType: MIME_TYPE,
        }),
      ),
    );

    await step('download (conteúdo idêntico)', async () => {
      const downloaded = await storage.download(storageKey);
      if (!downloaded.equals(SAMPLE_CONTENT)) {
        throw new Error('conteúdo baixado difere do enviado');
      }
    });

    const url = await step('getUrl', () => storage.getUrl(storageKey));
    if (url) console.log(`        URL: ${url}`);

    await step('delete', async () => {
      await storage.delete(storageKey);
      uploaded = false;
    });

    await step('confirmação da remoção (download deve falhar)', async () => {
      try {
        await storage.download(storageKey);
      } catch (error) {
        if (error instanceof StorageObjectNotFoundError) return;
        throw error;
      }
      throw new Error('objeto ainda existe após o delete');
    });
  } finally {
    if (uploaded) {
      await storage.delete(storageKey).catch(() => undefined);
    }
    await app.close();
  }
}

main()
  .catch((error: Error) => {
    failed = true;
    console.log(`FALHOU  inicialização: ${error.message}`);
  })
  .finally(() => {
    console.log(failed ? '\nSmoke test: FALHOU' : '\nSmoke test: OK');
    process.exit(failed ? 1 : 0);
  });
