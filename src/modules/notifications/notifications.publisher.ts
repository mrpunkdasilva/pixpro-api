import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';

import { KafkaService, type KafkaEventEnvelope } from '../events/kafka.service';
import type { NotificationKind } from './events.interface';

/** Monta o envelope canônico publicado em pixpro.notifications.events. */
@Injectable()
export class NotificationsPublisher {
  private readonly logger = new Logger(NotificationsPublisher.name);
  private readonly topic: string;

  constructor(
    private readonly kafka: KafkaService,
    config: ConfigService,
  ) {
    this.topic = config.get<string>(
      'KAFKA_NOTIFICATIONS_TOPIC',
      'pixpro.notifications.events',
    );
  }

  async publish(
    kind: NotificationKind,
    payload: Record<string, unknown>,
    correlationId: string,
    key: string,
    eventId?: string,
  ): Promise<KafkaEventEnvelope> {
    const event: KafkaEventEnvelope = {
      eventId: eventId ?? randomUUID(),
      type: kind,
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId,
      payload,
    };

    try {
      await this.kafka.publish(this.topic, event, `${kind}:${key}`);
    } catch (error) {
      // Broker indisponível não pode transformar um job válido em falha.
      this.logger.warn(
        `Notificação ${kind} persistida, mas não publicada: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    return event;
  }
}
