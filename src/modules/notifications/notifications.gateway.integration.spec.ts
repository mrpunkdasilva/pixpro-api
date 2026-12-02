import { KafkaService } from '../events/kafka.service';
import { WsConnectionRegistry } from '../websocket/ws-connection-registry';
import { NotificationsGateway } from './notifications.gateway';
import { NotificationsService } from './notifications.service';

function buildGateway() {
  let handler: ((event: unknown) => void | Promise<void>) | undefined;
  const kafka = {
    subscribe: jest.fn((callback: (event: unknown) => void | Promise<void>) => {
      handler = callback;
    }),
  } as unknown as KafkaService;
  const notifications = {
    findByEvent: jest.fn(),
  } as unknown as NotificationsService;
  const connections = {
    sendToUser: jest.fn(),
  } as unknown as WsConnectionRegistry;
  const gateway = new NotificationsGateway(kafka, notifications, connections);
  gateway.onModuleInit();
  return { handler: handler!, notifications, connections };
}

describe('NotificationsGateway', () => {
  it('entrega apenas ao dono da notificação persistida', async () => {
    const { handler, notifications, connections } = buildGateway();
    (notifications.findByEvent as jest.Mock).mockResolvedValue({
      ownerId: 'owner-1',
      jobId: 'job-1',
    });
    const event = {
      eventId: 'evt-1',
      type: 'processing.started',
      correlationId: 'corr-1',
      payload: { jobId: 'job-1', imageId: 'img-1' },
    };

    await handler(event);

    expect(notifications.findByEvent).toHaveBeenCalledWith(
      'processing.started',
      'job-1',
    );
    expect(connections.sendToUser).toHaveBeenCalledWith('owner-1', event);
  });

  it('ignora eventos de outros tipos e sem jobId', async () => {
    const { handler, notifications, connections } = buildGateway();

    await handler({ type: 'BatchQueued', payload: { jobId: 'job-1' } });
    await handler({
      type: 'processing.completed',
      payload: { imageId: 'img-1' },
    });

    expect(notifications.findByEvent).not.toHaveBeenCalled();
    expect(connections.sendToUser).not.toHaveBeenCalled();
  });

  it('não entrega quando a notificação não está persistida', async () => {
    const { handler, notifications, connections } = buildGateway();
    (notifications.findByEvent as jest.Mock).mockResolvedValue(null);

    await handler({
      type: 'processing.completed',
      payload: { jobId: 'job-9' },
    });

    expect(connections.sendToUser).not.toHaveBeenCalled();
  });
});
