import { type KafkaEventEnvelope, KafkaService } from '../events/kafka.service';
import { EventProcessingService } from './event-processing.service';
import { ProcessingEventConsumer } from './processing-event-consumer';
import { ProcessingHandlerRegistry } from './processing-handler.registry';

describe('ProcessingEventConsumer', () => {
  it('routes each Kafka event through retry and the registered handler', async () => {
    let subscriber:
      ((event: KafkaEventEnvelope) => Promise<void> | void) | undefined;
    const kafka = {
      subscribe: jest.fn((handler) => {
        subscriber = handler;
      }),
    } as unknown as KafkaService;
    const processing = {
      processWithRetry: jest.fn(async (_event, handler) => handler()),
    } as unknown as EventProcessingService;
    const handlers = new ProcessingHandlerRegistry();
    const handler = jest.fn();
    handlers.register('processing.requested', handler);
    new ProcessingEventConsumer(kafka, processing, handlers);
    const event: KafkaEventEnvelope = {
      eventId: 'evt-consumer',
      type: 'processing.requested',
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: 'corr-consumer',
      payload: { jobId: 'job-123', provider: 'cloudinary' },
    };

    await subscriber?.(event);

    expect(processing.processWithRetry).toHaveBeenCalledWith(
      event,
      expect.any(Function),
      { circuitBreakerKey: 'cloudinary' },
    );
    expect(handler).toHaveBeenCalledWith(event);
  });
});
