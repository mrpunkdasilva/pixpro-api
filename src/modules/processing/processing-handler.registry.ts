import { Injectable } from '@nestjs/common';
import { type KafkaEventEnvelope } from '../events/kafka.service';

export type ProcessingEventHandler = (
  event: KafkaEventEnvelope,
) => Promise<void> | void;

@Injectable()
export class ProcessingHandlerRegistry {
  private readonly handlers = new Map<string, ProcessingEventHandler>();

  // Associa cada tipo de evento a um único handler para evitar processamento ambíguo.
  register(eventType: string, handler: ProcessingEventHandler): void {
    if (this.handlers.has(eventType)) {
      throw new Error(`A handler is already registered for ${eventType}`);
    }
    this.handlers.set(eventType, handler);
  }

  // Encaminha o evento pelo tipo e falha explicitamente se não houver handler.
  async dispatch(event: KafkaEventEnvelope): Promise<void> {
    const handler = this.handlers.get(event.type);
    if (!handler) {
      throw Object.assign(
        new Error(`No processing handler is registered for ${event.type}`),
        { code: 'NO_HANDLER_REGISTERED' },
      );
    }
    await handler(event);
  }
}
