import { Injectable } from '@nestjs/common';
import { DeadLetterQueueService } from './dead-letter-queue.service';
import { CircuitBreakerRegistry } from './circuit-breaker';
import {
  classifyProcessingFailure,
  getRetryDelayMs,
  shouldRetryProcessingFailure,
  type ProcessingEventEnvelope,
} from './processing-retry.policy';

@Injectable()
export class EventProcessingService {
  constructor(
    private readonly deadLetterQueue: DeadLetterQueueService,
    private readonly circuitBreakers: CircuitBreakerRegistry,
  ) {}

  // Repete falhas temporárias com atraso exponencial; ao esgotar tentativas, envia à DLQ.
  async processWithRetry<T>(
    event: ProcessingEventEnvelope<T>,
    handler: () => Promise<void>,
    options: {
      maxRetries?: number;
      baseDelayMs?: number;
      circuitBreakerKey?: string;
    } = {},
  ): Promise<void> {
    const maxRetries = options.maxRetries ?? 3;
    const baseDelayMs = options.baseDelayMs ?? 1000;
    const circuitBreakerKey =
      options.circuitBreakerKey ?? 'image-processing-provider';

    for (let attempt = 0; ; attempt++) {
      try {
        await this.circuitBreakers.execute(circuitBreakerKey, handler);
        return;
      } catch (error) {
        const failure = classifyProcessingFailure({
          code: this.resolveErrorCode(error),
          message: this.resolveErrorMessage(error),
          stage: 'image-processing',
        });

        failure.maxRetries = maxRetries;
        failure.retryCount = attempt;

        if (shouldRetryProcessingFailure(failure, maxRetries)) {
          const delay = Math.max(baseDelayMs, getRetryDelayMs(attempt));
          await this.wait(delay);
          continue;
        }

        this.deadLetterQueue.enqueue(event.type, failure);
        throw error;
      }
    }
  }

  private async wait(delayMs: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  private resolveErrorCode(error: unknown): string {
    if (error instanceof Error && error.name === 'CircuitOpenError') {
      return 'SERVICE_UNAVAILABLE';
    }

    if (
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string'
    ) {
      return error.code.toUpperCase();
    }

    if (typeof error === 'object' && error !== null && 'code' in error) {
      const { code } = error as { code?: string };
      return typeof code === 'string' ? code.toUpperCase() : 'UNKNOWN_ERROR';
    }

    return 'UNKNOWN_ERROR';
  }

  private resolveErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }

    if (typeof error === 'string') {
      return error;
    }

    return 'Unexpected processing error';
  }
}
