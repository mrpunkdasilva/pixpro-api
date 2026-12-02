import { CircuitBreakerRegistry } from './circuit-breaker';
import { DeadLetterQueueService } from './dead-letter-queue.service';
import { EventProcessingService } from './event-processing.service';

describe('EventProcessingService', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('records permanent failures in the dead-letter queue without retrying', async () => {
    const deadLetterQueue = new DeadLetterQueueService();
    const service = new EventProcessingService(
      deadLetterQueue,
      new CircuitBreakerRegistry(),
    );
    const event = {
      eventId: 'evt-invalid',
      type: 'processing.requested',
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: 'corr-invalid',
      payload: { jobId: 'job-123' },
    };
    const handler = jest.fn().mockRejectedValue(
      Object.assign(new Error('Unsupported image format'), {
        code: 'INVALID_INPUT',
      }),
    );

    await expect(
      service.processWithRetry(event, handler, { maxRetries: 2 }),
    ).rejects.toThrow('Unsupported image format');

    expect(handler).toHaveBeenCalledTimes(1);
    expect(deadLetterQueue.getEntries()).toEqual([
      expect.objectContaining({
        eventType: 'processing.requested',
        code: 'INVALID_INPUT',
        type: 'permanent',
        retryable: false,
      }),
    ]);
  });

  it('executes successful work through the named circuit breaker', async () => {
    const circuitBreakers = new CircuitBreakerRegistry();
    const service = new EventProcessingService(
      new DeadLetterQueueService(),
      circuitBreakers,
    );
    const event = {
      eventId: 'evt-ok',
      type: 'processing.requested',
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: 'corr-ok',
      payload: { jobId: 'job-456' },
    };

    await service.processWithRetry(event, async () => undefined, {
      circuitBreakerKey: 'cloudinary',
    });

    expect(circuitBreakers.getState('cloudinary')).toBe('closed');
  });

  it('retries transient failures and succeeds on the next attempt', async () => {
    jest.useFakeTimers();
    const service = new EventProcessingService(
      new DeadLetterQueueService(),
      new CircuitBreakerRegistry(),
    );
    const event = {
      eventId: 'evt-retry',
      type: 'processing.requested',
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: 'corr-retry',
      payload: { jobId: 'job-retry' },
    };
    const handler = jest
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('Provider timed out'), {
          code: 'PROVIDER_TIMEOUT',
        }),
      )
      .mockResolvedValue(undefined);

    const processing = service.processWithRetry(event, handler);
    await jest.runAllTimersAsync();
    await expect(processing).resolves.toBeUndefined();
    expect(handler).toHaveBeenCalledTimes(2);
  });
});
