import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { EventPublisher } from './event-publisher';
import { EventsModule } from './events.module';
import { InMemoryEventPublisher } from './in-memory-event-publisher';
import { KafkaService } from './kafka.service';

describe('EventsModule', () => {
  const publishProcessingEvent = jest.fn().mockResolvedValue(undefined);

  const createModule = async (nodeEnv: string) =>
    Test.createTestingModule({ imports: [EventsModule] })
      .overrideProvider(ConfigService)
      .useValue({ get: () => nodeEnv })
      .overrideProvider(KafkaService)
      .useValue({ publishProcessingEvent })
      .compile();

  beforeEach(() => {
    publishProcessingEvent.mockClear();
  });

  it('encaminha BatchQueued ao tópico consumido pelo worker', async () => {
    const module = await createModule('development');

    try {
      const events = module.get(EventPublisher);
      const payload = { batchId: 'batch-1', effects: ['enhance'] };
      await events.publish('pixpro.images.events', {
        type: 'BatchQueued',
        version: 1,
        payload,
      });
      expect(publishProcessingEvent).toHaveBeenCalledTimes(1);
      expect(publishProcessingEvent).toHaveBeenCalledWith(
        {
          eventId: expect.any(String),
          type: 'BatchQueued',
          version: 1,
          occurredAt: expect.any(String),
          correlationId: expect.any(String),
          payload,
        },
        undefined,
      );
      expect(module.get(InMemoryEventPublisher).published).toEqual([]);
    } finally {
      await module.close();
    }
  });

  it('encaminha processing.requested preservando a correlação do payload', async () => {
    const module = await createModule('development');

    try {
      const events = module.get(EventPublisher);
      const payload = {
        jobId: 'job-1',
        imageId: 'image-1',
        duplicate: false,
        correlationId: 'correlation-1',
      };
      await events.publish('pixpro.images.events', {
        type: 'processing.requested',
        version: 1,
        payload,
      });
      expect(publishProcessingEvent).toHaveBeenCalledWith(
        {
          eventId: expect.any(String),
          type: 'processing.requested',
          version: 1,
          occurredAt: expect.any(String),
          correlationId: 'correlation-1',
          payload,
        },
        'correlation-1',
      );
    } finally {
      await module.close();
    }
  });

  it('usa o publisher em memória quando NODE_ENV é test', async () => {
    const module = await createModule('test');

    try {
      const events = module.get(EventPublisher);
      const inMemory = module.get(InMemoryEventPublisher);
      const payload = { jobId: 'job-1' };
      await events.publish('pixpro.images.events', {
        type: 'processing.requested',
        version: 1,
        payload,
      });
      expect(publishProcessingEvent).not.toHaveBeenCalled();
      expect(inMemory.published).toEqual([
        {
          topic: 'pixpro.images.events',
          payload: { type: 'processing.requested', version: 1, payload },
        },
      ]);
    } finally {
      await module.close();
    }
  });
});
