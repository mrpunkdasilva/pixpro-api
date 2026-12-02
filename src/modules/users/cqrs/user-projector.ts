import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { KafkaEventEnvelope } from '../../events/kafka.service';
import {
  UserProjection,
  UserSnapshot,
  USERS_READ_CONNECTION,
} from './user-projection.schema';
import { UserQueryCache } from './user-query-cache';

@Injectable()
export class UserProjector {
  constructor(
    @InjectModel(UserProjection.name, USERS_READ_CONNECTION)
    private readonly model: Model<UserProjection>,
    private readonly cache: UserQueryCache,
  ) {}

  /** Aplica eventos válidos à projeção sem permitir que revisões antigas sobrescrevam novas. */
  async apply(event: KafkaEventEnvelope): Promise<void> {
    const p = event.payload as UserSnapshot | null;
    if (
      event.type !== 'users.snapshot' ||
      event.version !== 1 ||
      !p ||
      !Types.ObjectId.isValid(p.id ?? '') ||
      !Number.isSafeInteger(p.revision) ||
      p.revision < 1 ||
      typeof p.deleted !== 'boolean' ||
      (!p.deleted &&
        (typeof p.name !== 'string' ||
          typeof p.email !== 'string' ||
          !['ACTIVE', 'INACTIVE'].includes(p.status ?? '') ||
          !p.createdAt ||
          !p.updatedAt ||
          !Number.isFinite(Date.parse(p.createdAt)) ||
          !Number.isFinite(Date.parse(p.updatedAt))))
    ) {
      throw Object.assign(new Error('Invalid user snapshot'), {
        code: 'INVALID_INPUT',
      });
    }
    // Lista explícita: credenciais nunca entram na projeção, mesmo com payload extra.
    const snapshot = p.deleted
      ? { revision: p.revision, deleted: true }
      : {
          revision: p.revision,
          deleted: false,
          name: p.name,
          email: p.email,
          status: p.status,
          createdAt: new Date(p.createdAt!),
          updatedAt: new Date(p.updatedAt!),
        };
    try {
      await this.model.updateOne(
        {
          _id: p.id,
          $or: [
            { revision: { $lt: p.revision } },
            { revision: { $exists: false } },
          ],
        },
        {
          $set: snapshot,
          ...(p.deleted
            ? {
                $unset: {
                  name: 1,
                  email: 1,
                  status: 1,
                  createdAt: 1,
                  updatedAt: 1,
                },
              }
            : {}),
        },
        { upsert: true },
      );
    } catch (error) {
      // Um evento antigo/duplicado tenta inserir o mesmo _id; não deve regredir estado.
      if ((error as { code?: number }).code !== 11000) throw error;
      const current = await this.model
        .findById(p.id)
        .select('revision')
        .lean()
        .exec();
      if (!current || current.revision < p.revision) throw error;
    }
    // Também invalidar no replay: o primeiro processamento pode ter caído aqui.
    await this.cache.invalidate();
  }
}
