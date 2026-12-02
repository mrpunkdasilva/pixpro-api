import { type EachMessagePayload } from 'kafkajs';
import { KafkaService, type KafkaRuntime } from './kafka.service';

const config = {
  brokers: ['localhost:9092'],
  clientId: 'pixpro-tests',
  groupId: 'pixpro-tests',
  processingTopic: 'pixpro.processing.events',
  deadLetterTopic: 'pixpro.processing.dlq',
};

describe('KafkaService', () => {
  let runtime: KafkaRuntime;
  let consumeMessage:
    ((payload: EachMessagePayload) => Promise<void>) | undefined;
  let service: KafkaService;

  beforeEach(() => {
    runtime = {
      admin: {
        connect: jest.fn().mockResolvedValue(undefined),
        disconnect: jest.fn().mockResolvedValue(undefined),
        createTopics: jest.fn().mockResolvedValue(true),
      },
      producer: {
        connect: jest.fn().mockResolvedValue(undefined),
        disconnect: jest.fn().mockResolvedValue(undefined),
        send: jest.fn().mockResolvedValue(undefined),
      },
      consumer: {
        connect: jest.fn().mockResolvedValue(undefined),
        disconnect: jest.fn().mockResolvedValue(undefined),
        subscribe: jest.fn().mockResolvedValue(undefined),
        run: jest.fn().mockImplementation(({ eachMessage }) => {
          consumeMessage = eachMessage;
          return Promise.resolve();
        }),
      },
    };
    consumeMessage = undefined;
    service = new KafkaService(config, () => runtime);
  });

  it('creates topics, publishes events, and dispatches consumed events', async () => {
    await service.connect();
    const callback = jest.fn();
    service.subscribe(callback);

    const event = {
      eventId: 'evt-1',
      type: 'processing.started',
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: 'corr-1',
      payload: { jobId: 'job-123', stage: 'validation' },
    };

    await service.publishProcessingEvent(event);

    expect(runtime.admin.createTopics).toHaveBeenCalledWith({
      topics: [
        { topic: config.processingTopic },
        { topic: config.deadLetterTopic },
      ],
    });
    expect(runtime.consumer.subscribe).toHaveBeenCalledWith({
      topic: config.processingTopic,
      fromBeginning: true,
    });
    expect(runtime.producer.send).toHaveBeenCalledWith({
      topic: config.processingTopic,
      messages: [{ key: event.eventId, value: JSON.stringify(event) }],
    });
    expect(service.getConnectionState()).toBe('connected');

    await consumeMessage?.({
      topic: config.processingTopic,
      partition: 0,
      message: {
        offset: '0',
        key: Buffer.from(event.eventId),
        value: Buffer.from(JSON.stringify(event)),
        timestamp: event.occurredAt,
        attributes: 0,
        headers: {},
      },
      heartbeat: async () => undefined,
      pause: () => () => undefined,
    });

    expect(callback).toHaveBeenCalledWith(event);
  });

  it('routes invalid consumed messages to the dead-letter topic', async () => {
    await service.connect();

    await consumeMessage?.({
      topic: config.processingTopic,
      partition: 0,
      message: {
        offset: '0',
        key: null,
        value: Buffer.from('{invalid json'),
        timestamp: new Date().toISOString(),
        attributes: 0,
        headers: {},
      },
      heartbeat: async () => undefined,
      pause: () => () => undefined,
    });

    expect(runtime.producer.send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        topic: config.deadLetterTopic,
        messages: [
          expect.objectContaining({
            value: expect.stringContaining('INVALID_EVENT_ENVELOPE'),
          }),
        ],
      }),
    );
  });

  it('routes subscriber failures to the dead-letter topic', async () => {
    await service.connect();
    const event = {
      eventId: 'evt-failed',
      type: 'processing.requested',
      version: 1,
      occurredAt: new Date().toISOString(),
      correlationId: 'corr-failed',
      payload: { jobId: 'job-failed' },
    };
    service.subscribe(() => {
      throw Object.assign(new Error('Provider failed'), {
        code: 'PROVIDER_TIMEOUT',
      });
    });

    await consumeMessage?.({
      topic: config.processingTopic,
      partition: 0,
      message: {
        offset: '0',
        key: Buffer.from(event.eventId),
        value: Buffer.from(JSON.stringify(event)),
        timestamp: event.occurredAt,
        attributes: 0,
        headers: {},
      },
      heartbeat: async () => undefined,
      pause: () => () => undefined,
    });

    expect(runtime.producer.send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        topic: config.deadLetterTopic,
        messages: [
          expect.objectContaining({
            key: event.eventId,
            value: expect.stringContaining('PROVIDER_TIMEOUT'),
          }),
        ],
      }),
    );
  });

  it('refuses publish calls while disconnected', async () => {
    jest
      .spyOn(runtime.admin, 'connect')
      .mockRejectedValue(new Error('broker unavailable'));

    await expect(
      service.publishProcessingEvent({
        eventId: 'evt-2',
        type: 'processing.failed',
        version: 1,
        occurredAt: new Date().toISOString(),
        correlationId: 'corr-2',
        payload: { jobId: 'job-456' },
      }),
    ).rejects.toThrow('broker unavailable');
    expect(service.getConnectionState()).toBe('disconnected');
  });
});
