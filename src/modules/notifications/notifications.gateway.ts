import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { KafkaService } from '../events/kafka.service';
import { WsConnectionRegistry } from '../websocket/ws-connection-registry';
import { isNotificationEventType } from './events.interface';
import { NotificationsService } from './notifications.service';

/** Ponte Kafka → WSS: entrega a notificação apenas ao dono do job. */
@Injectable()
export class NotificationsGateway implements OnModuleInit {
  private readonly logger = new Logger(NotificationsGateway.name);

  constructor(
    private readonly kafka: KafkaService,
    private readonly notifications: NotificationsService,
    private readonly connections: WsConnectionRegistry,
  ) {}

  onModuleInit(): void {
    this.kafka.subscribe((event) => {
      void this.deliver(event);
    });
  }

  private async deliver(event: {
    type: string;
    correlationId?: string;
    payload?: unknown;
  }): Promise<void> {
    if (!isNotificationEventType(event.type)) return;
    const payload = event.payload as { jobId?: unknown } | undefined;
    const jobId = typeof payload?.jobId === 'string' ? payload.jobId : null;
    if (!jobId) return;

    const notification = await this.notifications.findByEvent(
      event.type,
      jobId,
    );
    if (!notification) return;

    this.connections.sendToUser(String(notification.ownerId), event);
    this.logger.debug(
      `Notificação ${event.type} entregue ao usuário ${String(notification.ownerId)}`,
    );
  }
}
