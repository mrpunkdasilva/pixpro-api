import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { EventsModule } from '../events/events.module';
import { MetricsModule } from '../metrics/metrics.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CircuitBreakerModule } from './circuit-breaker.module';
import { DeadLetterQueueService } from './dead-letter-queue.service';
import { EventProcessingService } from './event-processing.service';
import { ProcessingEventConsumer } from './processing-event-consumer';
import { ProcessingHandlerRegistry } from './processing-handler.registry';
import { StorageModule } from '../storage/storage.module';
import { Batch, BatchSchema } from '../batches/schemas/batch.schema';
import { Image, ImageSchema } from '../images/schemas/image.schema';
import { ImageProcessorService } from './services/image-processor.service';
import { BatchQueuedHandler } from './handlers/batch-queued.handler';
import { JobRequestedHandler } from './handlers/job-requested.handler';
import { Job, JobSchema } from './schemas/job.schema';
import { AiModelCatalogueModule } from './ai/ai-model-catalogue.module';
import { RealImageAiService } from './ai/real-image-ai.service';

@Module({
  imports: [
    EventsModule,
    MetricsModule,
    forwardRef(() => NotificationsModule),
    AiModelCatalogueModule,
    CircuitBreakerModule,
    StorageModule,
    MongooseModule.forFeature([
      { name: Batch.name, schema: BatchSchema },
      { name: Image.name, schema: ImageSchema },
      { name: Job.name, schema: JobSchema },
    ]),
  ],
  providers: [
    DeadLetterQueueService,
    EventProcessingService,
    ProcessingEventConsumer,
    ProcessingHandlerRegistry,
    {
      provide: 'IMAGE_AI_PROVIDER',
      useExisting: RealImageAiService,
    },
    ImageProcessorService,
    RealImageAiService,
    BatchQueuedHandler,
    JobRequestedHandler,
  ],
  exports: [
    DeadLetterQueueService,
    EventProcessingService,
    ProcessingHandlerRegistry,
    'IMAGE_AI_PROVIDER',
    ImageProcessorService,
  ],
})
export class ProcessingModule {}
