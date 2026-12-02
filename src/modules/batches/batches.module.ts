import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BatchesController } from './batches.controller';
import { BatchesService } from './batches.service';
import { Batch, BatchSchema } from './schemas/batch.schema';
import { ProjectsModule } from '../projects/projects.module';
import { ImagesModule } from '../images/images.module';
import { MetricsModule } from '../metrics/metrics.module';

import { StorageModule } from '../storage/storage.module';
import { EventsModule } from '../events/events.module';
import { AiModelCatalogueModule } from '../processing/ai/ai-model-catalogue.module';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Batch.name, schema: BatchSchema }]),
    ProjectsModule,
    ImagesModule,
    MetricsModule,
    StorageModule,
    EventsModule,
    AiModelCatalogueModule,
  ],
  controllers: [BatchesController],
  providers: [BatchesService],
})
export class BatchesModule {}
