import { Injectable } from '@nestjs/common';
import { type ProcessingFailure } from './processing-retry.policy';

export type DeadLetterEntry = {
  eventType: string;
  stage: string;
  code: string;
  message: string;
  type: ProcessingFailure['type'];
  retryable: boolean;
  occurredAt: string;
};

@Injectable()
export class DeadLetterQueueService {
  private readonly queue: DeadLetterEntry[] = [];

  // Registra os metadados da falha para inspeção posterior sem reter o evento inteiro.
  enqueue(
    eventType: string,
    failure: Pick<
      ProcessingFailure,
      'code' | 'message' | 'stage' | 'type' | 'retryable'
    >,
  ): void {
    this.queue.push({
      eventType,
      stage: failure.stage,
      code: failure.code,
      message: failure.message,
      type: failure.type ?? 'transient',
      retryable: failure.retryable ?? false,
      occurredAt: new Date().toISOString(),
    });
  }

  // Retorna uma cópia para que consumidores não alterem a fila interna.
  getEntries(): DeadLetterEntry[] {
    return [...this.queue];
  }

  clear(): void {
    this.queue.length = 0;
  }
}
