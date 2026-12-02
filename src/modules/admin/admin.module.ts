import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuditModule } from '../audit/audit.module';
import { Batch, BatchSchema } from '../batches/schemas/batch.schema';
import { EventsModule } from '../events/events.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { Image, ImageSchema } from '../images/schemas/image.schema';
import { Project, ProjectSchema } from '../projects/schemas/project.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { AdminMetricsController } from './admin-metrics.controller';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';
import { AdminMetricsIndexesService } from './admin-metrics.indexes.service';
import { AdminMetricsService } from './admin-metrics.service';

@Module({
  imports: [
    AuditModule,
    EventsModule,
    NotificationsModule,
    UsersModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Project.name, schema: ProjectSchema },
      { name: Image.name, schema: ImageSchema },
      { name: Batch.name, schema: BatchSchema },
    ]),
  ],
  controllers: [AdminMetricsController, AdminUsersController],
  providers: [
    AdminMetricsService,
    AdminMetricsIndexesService,
    AdminUsersService,
  ],
})
export class AdminModule {}
