import { forwardRef, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';

import { EventsModule } from '../events/events.module';
import { WebSocketModule } from '../websocket/websocket.module';
import { LocalPasswordResetInbox } from './local-password-reset-inbox.service';
import {
  NOTIFICATION_RETENTION_CONFIG,
  resolveNotificationRetentionConfig,
} from './notification-retention.config';
import { NotificationRetentionJob } from './notification-retention.job';
import { NotificationsController } from './notifications.controller';
import { NotificationsGateway } from './notifications.gateway';
import { NotificationsPublisher } from './notifications.publisher';
import { NotificationsService } from './notifications.service';
import {
  Notification,
  NotificationSchema,
} from './schemas/notification.schema';

/** Persistência, publicação e entrega em tempo real das notificações. */
@Module({
  imports: [
    EventsModule,
    forwardRef(() => WebSocketModule),
    MongooseModule.forFeature([
      { name: Notification.name, schema: NotificationSchema },
    ]),
  ],
  controllers: [NotificationsController],
  providers: [
    LocalPasswordResetInbox,
    NotificationsPublisher,
    NotificationsService,
    NotificationsGateway,
    NotificationRetentionJob,
    {
      provide: NOTIFICATION_RETENTION_CONFIG,
      inject: [ConfigService],
      useFactory: resolveNotificationRetentionConfig,
    },
  ],
  exports: [
    LocalPasswordResetInbox,
    NotificationsService,
    NOTIFICATION_RETENTION_CONFIG,
  ],
})
export class NotificationsModule {}
