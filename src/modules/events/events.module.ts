import { Module } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EventPublisher } from './event-publisher';
import { InMemoryEventPublisher } from './in-memory-event-publisher';
import { KafkaService } from './kafka.service';

const KAFKA_EVENT_TYPES = new Set(['BatchQueued', 'processing.requested']);

@Module({
  imports: [ConfigModule],
  providers: [
    InMemoryEventPublisher,
    {
      provide: EventPublisher,
      inject: [ConfigService, KafkaService, InMemoryEventPublisher],
      useFactory: (
        config: ConfigService,
        kafka: KafkaService,
        inMemory: InMemoryEventPublisher,
      ): EventPublisher => {
        if (config.get<string>('NODE_ENV') === 'test') return inMemory;

        return {
          async publish(topic, event) {
            const eventType = typeof event.type === 'string' ? event.type : '';
            if (!KAFKA_EVENT_TYPES.has(eventType))
              return inMemory.publish(topic, event);

            const eventId = randomUUID();
            const payload: Record<string, unknown> =
              typeof event.payload === 'object' && event.payload !== null
                ? (event.payload as Record<string, unknown>)
                : {};
            const payloadCorrelationId =
              typeof payload.correlationId === 'string' &&
              payload.correlationId.trim()
                ? payload.correlationId
                : undefined;
            await kafka.publishProcessingEvent(
              {
                eventId,
                type: eventType,
                version: 1,
                occurredAt: new Date().toISOString(),
                correlationId: payloadCorrelationId ?? eventId,
                payload,
              },
              payloadCorrelationId,
            );
          },
        };
      },
    },
    {
      provide: KafkaService,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new KafkaService({
          brokers: config
            .get<string>('KAFKA_BROKERS', 'localhost:9094')
            .split(',')
            .map((broker) => broker.trim())
            .filter(Boolean),
          clientId: config.get<string>('KAFKA_CLIENT_ID', 'pixpro-api'),
          groupId: config.get<string>('KAFKA_GROUP_ID', 'pixpro-processing'),
          processingTopic: config.get<string>(
            'KAFKA_PROCESSING_TOPIC',
            'pixpro.processing.events',
          ),
          deadLetterTopic: config.get<string>(
            'KAFKA_DLQ_TOPIC',
            'pixpro.processing.dlq',
          ),
          enabled: config.get<string>('NODE_ENV') !== 'test',
        }),
    },
  ],
  exports: [EventPublisher, KafkaService],
})
export class EventsModule {}
