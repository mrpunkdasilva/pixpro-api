import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { ImagesModule } from '../images/images.module';
import { StorageModule } from '../storage/storage.module';
import { ImageExpirationJob } from './jobs/image-expiration.job';
import {
  STORAGE_LIFECYCLE_CONFIG,
  resolveStorageLifecycleConfig,
} from './storage-lifecycle.config';
import {
  StorageWebhookReceipt,
  StorageWebhookReceiptSchema,
} from './schemas/storage-webhook-receipt.schema';
import { StorageWebhookController } from './webhook/storage-webhook.controller';
import { StorageWebhookService } from './webhook/storage-webhook.service';

/** Webhooks do storage e job de expiração que mantêm o estado das imagens. */
@Module({
  imports: [
    ConfigModule,
    ImagesModule,
    StorageModule,
    MongooseModule.forFeature([
      { name: StorageWebhookReceipt.name, schema: StorageWebhookReceiptSchema },
    ]),
  ],
  controllers: [StorageWebhookController],
  providers: [
    {
      provide: STORAGE_LIFECYCLE_CONFIG,
      inject: [ConfigService],
      useFactory: resolveStorageLifecycleConfig,
    },
    StorageWebhookService,
    ImageExpirationJob,
  ],
  exports: [ImageExpirationJob],
})
export class StorageLifecycleModule {}
