import { type KafkaEventEnvelope } from '../events/kafka.service';
import { ProcessingHandlerRegistry } from './processing-handler.registry';

describe('ProcessingHandlerRegistry', () => {
  const event: KafkaEventEnvelope = {
    eventId: 'evt-registry',
    type: 'processing.requested',
    version: 1,
    occurredAt: new Date().toISOString(),
    correlationId: 'corr-registry',
    payload: { jobId: 'job-123' },
  };

  it('rejects duplicate registrations and missing handlers', async () => {
    const registry = new ProcessingHandlerRegistry();
    const handler = jest.fn();
    registry.register(event.type, handler);

    expect(() => registry.register(event.type, handler)).toThrow(
      `A handler is already registered for ${event.type}`,
    );
    await expect(
      registry.dispatch({ ...event, type: 'processing.unknown' }),
    ).rejects.toMatchObject({ code: 'NO_HANDLER_REGISTERED' });
  });

  it('dispatches events to their registered handler', async () => {
    const registry = new ProcessingHandlerRegistry();
    const handler = jest.fn();
    registry.register(event.type, handler);

    await registry.dispatch(event);

    expect(handler).toHaveBeenCalledWith(event);
  });
});
