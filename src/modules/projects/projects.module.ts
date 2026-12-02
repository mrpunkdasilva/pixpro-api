import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { EventsModule } from '../events/events.module';
import { ProjectsService } from './projects.service';
import { ProjectsController } from './projects.controller';
import { Project, ProjectSchema } from './schemas/project.schema';
import { Batch, BatchSchema } from '../batches/schemas/batch.schema';
import { Image, ImageSchema } from '../images/schemas/image.schema';
import {
  ProjectFolder,
  ProjectFolderSchema,
} from './schemas/project-folder.schema';
import { ProjectFoldersService } from './project-folders.service';
import { ProjectFoldersController } from './project-folders.controller';
import { ImageFolderController } from './image-folder.controller';
import { AiModelCatalogueModule } from '../processing/ai/ai-model-catalogue.module';
import { ProjectAiConfigController } from './ai-config/project-ai-config.controller';
import { ParameterValidatorService } from './ai-config/parameter-validator.service';
import { ProjectAiConfigService } from './ai-config/project-ai-config.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Project.name, schema: ProjectSchema },
      { name: Batch.name, schema: BatchSchema },
      { name: Image.name, schema: ImageSchema },
      { name: ProjectFolder.name, schema: ProjectFolderSchema },
    ]),
    EventsModule,
    AiModelCatalogueModule,
  ],
  controllers: [
    ProjectsController,
    ProjectFoldersController,
    ImageFolderController,
    ProjectAiConfigController,
  ],
  providers: [
    ProjectsService,
    ProjectFoldersService,
    ProjectAiConfigService,
    ParameterValidatorService,
  ],
  exports: [ProjectsService, ProjectAiConfigService, ParameterValidatorService],
})
export class ProjectsModule {}
