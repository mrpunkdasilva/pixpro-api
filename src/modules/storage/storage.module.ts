import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { CircuitBreakerRegistry } from '../processing/circuit-breaker';
import { CircuitBreakerModule } from '../processing/circuit-breaker.module';
import { resolveStorageConfig } from './storage-config';
import { createStorageProvider } from './storage-provider.factory';
import { StorageProvider } from './storage-provider.interface';
import { STORAGE_PROVIDER } from './storage.tokens';

/** Registra o provider escolhido como dependência injetável do NestJS. */
@Module({
  imports: [ConfigModule, CircuitBreakerModule],
  providers: [
    {
      provide: STORAGE_PROVIDER,
      inject: [ConfigService, CircuitBreakerRegistry],
      useFactory: (
        config: ConfigService,
        circuitBreakers: CircuitBreakerRegistry,
      ): StorageProvider => {
        const storageConfig = resolveStorageConfig({
          NODE_ENV: config.get<string>('NODE_ENV'),
          STORAGE_PROVIDER: config.get<string>('STORAGE_PROVIDER'),
          STORAGE_LOCAL_DIR: config.get<string>('STORAGE_LOCAL_DIR'),
          CLOUDINARY_CLOUD_NAME: config.get<string>('CLOUDINARY_CLOUD_NAME'),
          CLOUDINARY_API_KEY: config.get<string>('CLOUDINARY_API_KEY'),
          CLOUDINARY_API_SECRET: config.get<string>('CLOUDINARY_API_SECRET'),
        });
        new Logger('StorageModule').log(
          `Storage provider selected: ${storageConfig.provider}`,
        );
        return createStorageProvider(storageConfig, circuitBreakers);
      },
    },
  ],
  exports: [STORAGE_PROVIDER],
})
export class StorageModule {}
