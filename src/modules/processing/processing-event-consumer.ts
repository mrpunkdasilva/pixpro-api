import { Injectable } from '@nestjs/common';
import { KafkaService } from '../events/kafka.service';
import { EventProcessingService } from './event-processing.service';
import { ProcessingHandlerRegistry } from './processing-handler.registry';

@Injectable()
export class ProcessingEventConsumer {
  constructor(
    private readonly kafka: KafkaService,
    private readonly processing: EventProcessingService,
    private readonly handlers: ProcessingHandlerRegistry,
  ) {
    this.kafka.subscribe((event) =>
      this.processing.processWithRetry(
        event,
        () => this.handlers.dispatch(event),
        {
          circuitBreakerKey: this.getCircuitBreakerKey(event),
        },
      ),
    );
  }

  private getCircuitBreakerKey(event: {
    type: string;
    payload: unknown;
  }): string {
    if (
      typeof event.payload === 'object' &&
      event.payload !== null &&
      'provider' in event.payload &&
      typeof event.payload.provider === 'string'
    ) {
      return event.payload.provider;
    }
    return event.type;
  }
}
