import { Injectable } from '@nestjs/common';
import { EventPayload, EventPublisher } from './event-publisher';

export interface PublishedEvent {
  topic: string;
  payload: EventPayload;
}

// Guarda eventos em memória para testes e fluxos sem transporte externo.
@Injectable()
export class InMemoryEventPublisher extends EventPublisher {
  readonly published: PublishedEvent[] = [];

  // Armazena o evento sem I/O, preservando a mesma porta usada pelo transporte real.
  publish(topic: string, payload: EventPayload): Promise<void> {
    this.published.push({ topic, payload });
    return Promise.resolve();
  }

  clear(): void {
    this.published.length = 0;
  }
}
