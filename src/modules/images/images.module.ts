import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';
import { ImageIndexesService } from './image-indexes.service';
import { ImageLifecycleService } from './image-lifecycle.service';
import { EventsModule } from '../events/events.module';
import { Image, ImageSchema } from './schemas/image.schema';
import { Project, ProjectSchema } from '../projects/schemas/project.schema';
import { StorageModule } from '../storage/storage.module';
import { Batch, BatchSchema } from '../batches/schemas/batch.schema';
import { AiModelCatalogueModule } from '../processing/ai/ai-model-catalogue.module';
import { JobsService } from '../processing/jobs.service';
import { JobIndexesService } from '../processing/job-indexes.service';
import { Job, JobSchema } from '../processing/schemas/job.schema';
import { ProjectsModule } from '../projects/projects.module';
import { JobsController } from '../processing/jobs.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Image.name, schema: ImageSchema },
      { name: Project.name, schema: ProjectSchema },
      { name: Batch.name, schema: BatchSchema },
      { name: Job.name, schema: JobSchema },
    ]),
    StorageModule,
    EventsModule,
    AiModelCatalogueModule,
    ProjectsModule,
  ],
  controllers: [ImagesController, JobsController],
  providers: [
    ImagesService,
    ImageIndexesService,
    ImageLifecycleService,
    JobsService,
    JobIndexesService,
  ],
  // Exportação Service e o MongooseModule para que o BatchesModule possa criar as imagens
  exports: [ImagesService, ImageLifecycleService, MongooseModule],
})
export class ImagesModule {}
