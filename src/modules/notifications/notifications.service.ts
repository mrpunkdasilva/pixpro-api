import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { FilterQuery, Model, Types } from 'mongoose';

import type { NotificationKind } from './events.interface';
import {
  NOTIFICATION_RETENTION_CONFIG,
  NOTIFICATION_RETENTION_DEFAULTS,
  type NotificationRetentionConfig,
} from './notification-retention.config';
import { QueryNotificationsDto } from './dto/query-notifications.dto';
import { NotificationPageDto } from './dto/notification-response.dto';
import { NotificationsPublisher } from './notifications.publisher';
import {
  Notification,
  NotificationDocument,
  type NotificationResultKeys,
} from './schemas/notification.schema';

export interface NotificationRecordInput {
  kind: NotificationKind;
  ownerId: string;
  jobId: string;
  imageId: string;
  correlationId: string;
  eventId?: string;
  params?: Record<string, unknown>;
  resultKeys?: NotificationResultKeys | null;
  payload: Record<string, unknown>;
}

interface NotificationCursor {
  createdAt: Date;
  id: Types.ObjectId;
}

interface NotificationRow {
  _id: Types.ObjectId;
  eventId?: string;
  kind: NotificationKind;
  titleKey: string;
  messageKey: string;
  params?: Record<string, unknown>;
  jobId: string;
  imageId: string;
  correlationId?: string | null;
  resultKeys?: NotificationResultKeys | null;
  readAt?: Date | null;
  createdAt?: Date;
}

const KEYS: Record<NotificationKind, { titleKey: string; messageKey: string }> =
  {
    'processing.started': {
      titleKey: 'app.notifications.items.startedTitle',
      messageKey: 'app.notifications.items.startedMessage',
    },
    'processing.completed': {
      titleKey: 'app.notifications.items.completedTitle',
      messageKey: 'app.notifications.items.completedMessage',
    },
    'processing.failed': {
      titleKey: 'app.notifications.items.failedTitle',
      messageKey: 'app.notifications.items.failedJobMessage',
    },
  };

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function encodeNotificationCursor(row: {
  _id: unknown;
  createdAt: Date;
}): string {
  return Buffer.from(
    JSON.stringify({
      t: row.createdAt.toISOString(),
      i: String(row._id),
    }),
  ).toString('base64url');
}

export function decodeNotificationCursor(value: string): NotificationCursor {
  try {
    const raw = JSON.parse(
      Buffer.from(value, 'base64url').toString('utf8'),
    ) as { t?: unknown; i?: unknown };
    if (typeof raw.t !== 'string' || typeof raw.i !== 'string') {
      throw new Error('invalid_cursor');
    }
    const createdAt = new Date(raw.t);
    if (Number.isNaN(createdAt.getTime()) || !Types.ObjectId.isValid(raw.i)) {
      throw new Error('invalid_cursor');
    }
    return { createdAt, id: new Types.ObjectId(raw.i) };
  } catch {
    throw new BadRequestException('Cursor inválido.');
  }
}

/** Persiste a notificação antes da entrega em tempo real (histórico/recuperação). */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectModel(Notification.name)
    private readonly model: Model<NotificationDocument>,
    private readonly publisher: NotificationsPublisher,
    @Optional()
    @Inject(NOTIFICATION_RETENTION_CONFIG)
    private readonly retention: NotificationRetentionConfig = NOTIFICATION_RETENTION_DEFAULTS,
  ) {}

  async record(input: NotificationRecordInput): Promise<NotificationDocument> {
    const keys = KEYS[input.kind];
    const eventId = input.eventId ?? randomUUID();
    const notification = await this.model.findOneAndUpdate(
      {
        ownerId: input.ownerId,
        kind: input.kind,
        jobId: input.jobId,
      },
      {
        $setOnInsert: {
          ownerId: input.ownerId,
          kind: input.kind,
          jobId: input.jobId,
          titleKey: keys.titleKey,
          messageKey: keys.messageKey,
          readAt: null,
          eventId,
        },
        $set: {
          imageId: input.imageId,
          params: input.params ?? {},
          correlationId: input.correlationId,
          resultKeys:
            input.resultKeys ??
            (input.payload['resultKeys'] as
              NotificationResultKeys | undefined) ??
            null,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    if (!notification) {
      throw new Error('notification_persist_failed');
    }

    // A publicação é o passo final: se o broker estiver fora, o histórico já existe.
    await this.publisher.publish(
      input.kind,
      input.payload,
      input.correlationId,
      input.jobId,
      notification.eventId || eventId,
    );
    return notification;
  }

  async list(
    ownerId: string,
    query: QueryNotificationsDto,
  ): Promise<NotificationPageDto> {
    const cursor = query.since
      ? decodeNotificationCursor(query.since)
      : undefined;
    return this.fetchPage(ownerId, query, cursor);
  }

  async listSince(
    ownerId: string,
    since: string,
    query: QueryNotificationsDto,
  ): Promise<NotificationPageDto> {
    return this.fetchPage(ownerId, query, decodeNotificationCursor(since));
  }

  async countUnread(ownerId: string): Promise<number> {
    return this.model.countDocuments({ ownerId, readAt: null }).exec();
  }

  async findByEvent(
    kind: NotificationKind,
    jobId: string,
  ): Promise<NotificationDocument | null> {
    try {
      return await this.model.findOne({ kind, jobId }).exec();
    } catch (error) {
      this.logger.warn(
        `Falha ao localizar notificação para entrega: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  private async fetchPage(
    ownerId: string,
    query: QueryNotificationsDto,
    cursor?: NotificationCursor,
  ): Promise<NotificationPageDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const conditions: FilterQuery<NotificationDocument>[] = [{ ownerId }];

    if (query.kind) conditions.push({ kind: query.kind });

    const read = query.read ?? (query.unreadOnly ? false : undefined);
    if (read === false) conditions.push({ readAt: null });
    if (read === true) conditions.push({ readAt: { $ne: null } });

    const search = query.search?.trim();
    if (search) {
      const pattern = new RegExp(escapeRegex(search), 'i');
      conditions.push({
        $or: [
          { titleKey: pattern },
          { messageKey: pattern },
          { 'params.name': pattern },
        ],
      });
    }

    if (cursor) {
      conditions.push({
        $or: [
          { createdAt: { $gt: cursor.createdAt } },
          { createdAt: cursor.createdAt, _id: { $gt: cursor.id } },
        ],
      });
    }

    const filter: FilterQuery<NotificationDocument> =
      conditions.length === 1 ? conditions[0] : { $and: conditions };
    const [rows, total, unreadCount] = await Promise.all([
      this.model
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.model.countDocuments(filter).exec(),
      this.model.countDocuments({ ownerId, readAt: null }).exec(),
    ]);

    return {
      items: (rows as unknown as NotificationRow[]).map((row) =>
        this.toItem(row),
      ),
      page,
      limit,
      total,
      retentionDays: this.retention.retentionDays,
      unreadCount,
    };
  }

  private toItem(row: NotificationRow) {
    const id = String(row._id);
    const createdAt = row.createdAt ?? new Date();
    return {
      id,
      _id: id,
      eventId: row.eventId ?? id,
      kind: row.kind,
      titleKey: row.titleKey,
      messageKey: row.messageKey,
      params: row.params ?? {},
      read: row.readAt !== null && row.readAt !== undefined,
      readAt: row.readAt ? row.readAt.toISOString() : null,
      createdAt: createdAt.toISOString(),
      jobId: row.jobId,
      imageId: row.imageId,
      correlationId: row.correlationId ?? null,
      resultKeys: row.resultKeys ?? null,
      cursor: encodeNotificationCursor({ _id: row._id, createdAt }),
    };
  }
}
