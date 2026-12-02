import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { NotificationsPublisher } from './notifications.publisher';
import {
  NotificationsService,
  decodeNotificationCursor,
  encodeNotificationCursor,
} from './notifications.service';
import type { QueryNotificationsDto } from './dto/query-notifications.dto';

const OWNER = '507f1f77bcf86cd799439011';
const ID = new Types.ObjectId('507f1f77bcf86cd799439012');
const CREATED = new Date('2026-11-26T12:00:00.000Z');

function buildService(rows: unknown[] = [], total = 0) {
  const find = jest.fn().mockReturnValue({
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(rows),
  });
  const countDocuments = jest
    .fn()
    .mockReturnValueOnce({ exec: jest.fn().mockResolvedValue(total) })
    .mockReturnValueOnce({ exec: jest.fn().mockResolvedValue(0) });
  const model = { find, countDocuments };
  const publisher = { publish: jest.fn().mockResolvedValue({}) };
  const service = new NotificationsService(
    model as never,
    publisher as unknown as NotificationsPublisher,
    { retentionDays: 30, jobIntervalMs: 0, jobBatchSize: 2 },
  );
  return { service, model, find, countDocuments, publisher };
}

describe('NotificationsService history', () => {
  it('round-trips the opaque cursor', () => {
    const cursor = encodeNotificationCursor({ _id: ID, createdAt: CREATED });
    const decoded = decodeNotificationCursor(cursor);
    expect(decoded.id.toString()).toBe(ID.toString());
    expect(decoded.createdAt.toISOString()).toBe(CREATED.toISOString());
  });

  it('rejects malformed cursors', () => {
    expect(() => decodeNotificationCursor('not-a-cursor')).toThrow(
      BadRequestException,
    );
  });

  it('lists newest first with owner, kind and read filters', async () => {
    const { service, find } = buildService(
      [
        {
          _id: ID,
          eventId: 'evt-1',
          kind: 'processing.completed',
          titleKey: 'title',
          messageKey: 'message',
          params: { name: 'Foto.jpg' },
          jobId: 'job-1',
          imageId: 'img-1',
          correlationId: 'corr-1',
          resultKeys: null,
          readAt: null,
          createdAt: CREATED,
        },
      ],
      1,
    );

    const page = await service.list(OWNER, {
      page: 1,
      limit: 10,
      kind: 'processing.completed',
      unreadOnly: true,
    } as QueryNotificationsDto);

    expect(page).toMatchObject({
      page: 1,
      limit: 10,
      total: 1,
      retentionDays: 30,
      unreadCount: 0,
    });
    expect(page.items[0]).toMatchObject({
      id: ID.toString(),
      eventId: 'evt-1',
      read: false,
      cursor: expect.any(String),
    });
    expect(find.mock.calls[0][0]).toMatchObject({
      $and: [
        { ownerId: OWNER },
        { kind: 'processing.completed' },
        { readAt: null },
      ],
    });
    expect(find.mock.calls[0][0]).not.toHaveProperty('since');
  });

  it('uses the cursor boundary for since replay', async () => {
    const { service, find } = buildService([], 0);
    const since = encodeNotificationCursor({ _id: ID, createdAt: CREATED });

    await service.listSince(OWNER, since, {
      page: 1,
      limit: 10,
      since,
    } as QueryNotificationsDto);

    const filter = find.mock.calls[0][0] as {
      $and: Array<Record<string, unknown>>;
    };
    expect(filter.$and).toContainEqual({
      $or: [
        { createdAt: { $gt: CREATED } },
        { createdAt: CREATED, _id: { $gt: ID } },
      ],
    });
  });

  it('reuses the persisted eventId when recording', async () => {
    const notification = {
      eventId: 'evt-persisted',
      ownerId: OWNER,
    };
    const model = {
      findOneAndUpdate: jest.fn().mockResolvedValue(notification),
    };
    const publisher = { publish: jest.fn().mockResolvedValue({}) };
    const service = new NotificationsService(
      model as never,
      publisher as unknown as NotificationsPublisher,
      { retentionDays: 30, jobIntervalMs: 0, jobBatchSize: 2 },
    );

    await service.record({
      kind: 'processing.started',
      ownerId: OWNER,
      jobId: 'job-1',
      imageId: 'img-1',
      correlationId: 'corr-1',
      eventId: 'evt-new',
      payload: { jobId: 'job-1' },
    });

    expect(publisher.publish).toHaveBeenCalledWith(
      'processing.started',
      { jobId: 'job-1' },
      'corr-1',
      'job-1',
      'evt-persisted',
    );
  });
});
