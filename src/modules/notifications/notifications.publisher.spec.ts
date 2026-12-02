import { ConfigService } from '@nestjs/config';

import { KafkaService } from '../events/kafka.service';
import { NotificationsPublisher } from './notifications.publisher';

describe('NotificationsPublisher', () => {
  it('publica o envelope canônico no tópico de notificações', async () => {
    const publish = jest.fn().mockResolvedValue(undefined);
    const publisher = new NotificationsPublisher(
      { publish } as unknown as KafkaService,
      new ConfigService({
        KAFKA_NOTIFICATIONS_TOPIC: 'pixpro.notifications.events',
      }),
    );

    const event = await publisher.publish(
      'processing.started',
      { jobId: 'job-1', status: 'running' },
      'corr-1',
      'job-1',
    );

    expect(event).toMatchObject({
      type: 'processing.started',
      version: 1,
      correlationId: 'corr-1',
      payload: { jobId: 'job-1', status: 'running' },
    });
    expect(event.eventId).toEqual(expect.any(String));
    expect(event.occurredAt).toEqual(expect.any(String));
    expect(publish).toHaveBeenCalledWith(
      'pixpro.notifications.events',
      event,
      'processing.started:job-1',
    );
  });

  it('não propaga falha do broker', async () => {
    const publish = jest.fn().mockRejectedValue(new Error('broker offline'));
    const publisher = new NotificationsPublisher(
      { publish } as unknown as KafkaService,
      new ConfigService({}),
    );

    await expect(
      publisher.publish('processing.completed', {}, 'corr-2', 'job-2'),
    ).resolves.toMatchObject({ type: 'processing.completed' });
  });
});
