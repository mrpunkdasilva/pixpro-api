import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';
import type Redis from 'ioredis';
import { KafkaEventEnvelope, KafkaService } from '../../events/kafka.service';
import { User } from '../schemas/user.schema';
import { UserProjector } from './user-projector';
import { UserProjection, UserSnapshot } from './user-projection.schema';
import { UsersOutbox } from './users-outbox';
import { UserQueryCache } from './user-query-cache';
import { UsersReadService } from './users-read.service';

const id = '60d5ec49f1d2c81128d4e5f6';
const snapshot: UserSnapshot = {
  id,
  revision: 2,
  deleted: false,
  name: 'Ana',
  email: 'ana@example.test',
  status: 'ACTIVE',
  createdAt: '2026-11-03T12:00:00.000Z',
  updatedAt: '2026-11-03T12:01:00.000Z',
};
const event: KafkaEventEnvelope = {
  eventId: `${id}:2`,
  type: 'users.snapshot',
  version: 1,
  occurredAt: snapshot.updatedAt!,
  correlationId: 'request-1',
  payload: snapshot,
};

describe('UserProjector', () => {
  const model = { updateOne: jest.fn(), findById: jest.fn() };
  const cache = { invalidate: jest.fn() };
  const projector = new UserProjector(
    model as unknown as Model<UserProjection>,
    cache as unknown as UserQueryCache,
  );
  beforeEach(() => {
    jest.resetAllMocks();
    cache.invalidate.mockResolvedValue(undefined);
  });

  it('projeta somente campos públicos e exige revisão crescente', async () => {
    await projector.apply({
      ...event,
      payload: { ...snapshot, passwordHash: 'sensitive' },
    });
    expect(model.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: id,
        $or: [{ revision: { $lt: 2 } }, { revision: { $exists: false } }],
      }),
      {
        $set: {
          revision: 2,
          deleted: false,
          name: 'Ana',
          email: 'ana@example.test',
          status: 'ACTIVE',
          createdAt: new Date(snapshot.createdAt!),
          updatedAt: new Date(snapshot.updatedAt!),
        },
      },
      { upsert: true },
    );
    expect(cache.invalidate).toHaveBeenCalledTimes(1);
  });

  it('ignora duplicação/ordem antiga e repete invalidação', async () => {
    model.updateOne.mockRejectedValue({ code: 11000 });
    model.findById.mockReturnValue({
      select: () => ({ lean: () => ({ exec: async () => ({ revision: 3 }) }) }),
    });
    await expect(projector.apply(event)).resolves.toBeUndefined();
    expect(cache.invalidate).toHaveBeenCalled();
  });

  it('não oculta colisão que não corresponde a uma revisão já aplicada', async () => {
    model.updateOne.mockRejectedValue({ code: 11000 });
    model.findById.mockReturnValue({
      select: () => ({ lean: () => ({ exec: async () => ({ revision: 1 }) }) }),
    });
    await expect(projector.apply(event)).rejects.toEqual({ code: 11000 });
  });

  it('mantém tombstone sem dados pessoais para impedir ressurreição', async () => {
    await projector.apply({
      ...event,
      payload: { id, revision: 3, deleted: true },
    });
    expect(model.updateOne.mock.calls[0][1]).toEqual({
      $set: { revision: 3, deleted: true },
      $unset: { name: 1, email: 1, status: 1, createdAt: 1, updatedAt: 1 },
    });
  });

  it.each([
    { ...snapshot, revision: 0 },
    { ...snapshot, id: 'invalid' },
    { ...snapshot, createdAt: 'invalid-date' },
    { ...snapshot, status: 'INVALID' },
    null,
  ])('rejeita snapshot inválido antes de persistir: %p', async (payload) => {
    await expect(projector.apply({ ...event, payload })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('propaga falha de banco para retry/DLQ', async () => {
    model.updateOne.mockRejectedValue(new Error('database down'));
    await expect(projector.apply(event)).rejects.toThrow('database down');
    expect(cache.invalidate).not.toHaveBeenCalled();
  });
});

describe('UsersOutbox', () => {
  const model = { find: jest.fn(), updateOne: jest.fn() };
  const kafka = { publishProcessingEvent: jest.fn() };
  const outbox = new UsersOutbox(
    model as unknown as Model<User>,
    kafka as unknown as KafkaService,
    {} as ConfigService,
  );
  beforeEach(() => {
    jest.resetAllMocks();
    const doc = {
      ...snapshot,
      _id: new Types.ObjectId(id),
      createdAt: new Date(snapshot.createdAt!),
      updatedAt: new Date(snapshot.updatedAt!),
      passwordHash: 'never-publish',
    };
    model.find.mockReturnValue({
      select: () => ({
        sort: () => ({
          limit: () => ({ lean: () => ({ exec: async () => [doc] }) }),
        }),
      }),
    });
  });

  it('publica snapshot seguro com chave do usuário antes de limpar a revisão', async () => {
    kafka.publishProcessingEvent.mockImplementation(async () => {
      expect(model.updateOne).not.toHaveBeenCalled();
    });
    await outbox.flush();
    expect(kafka.publishProcessingEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: `${id}:2`, payload: snapshot }),
      id,
    );
    expect(
      JSON.stringify(kafka.publishProcessingEvent.mock.calls),
    ).not.toContain('never-publish');
    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: new Types.ObjectId(id), revision: 2 },
      { $set: { projectionPending: false } },
      { timestamps: false },
    );
  });

  it('não perde pendência se Kafka estiver indisponível', async () => {
    kafka.publishProcessingEvent.mockRejectedValue(new Error('broker down'));
    await expect(outbox.flush()).rejects.toThrow('broker down');
    expect(model.updateOne).not.toHaveBeenCalled();
  });
});

describe('UserQueryCache', () => {
  const redis = { get: jest.fn(), set: jest.fn() };
  const cache = new UserQueryCache(redis as unknown as Redis);
  beforeEach(() => jest.resetAllMocks());

  it('usa TTL curto e evita repetir a consulta em cache hit', async () => {
    const load = jest.fn().mockResolvedValue({ items: [] });
    redis.get.mockResolvedValueOnce('v1').mockResolvedValueOnce(null);
    await cache.remember({ page: 1 }, load);
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringContaining('users:read:v1:'),
      '{"items":[]}',
      'EX',
      15,
    );
    redis.get.mockResolvedValueOnce('v1').mockResolvedValueOnce('{"items":[]}');
    await cache.remember({ page: 1 }, load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('consulta banco quando Redis falha', async () => {
    redis.get.mockRejectedValue(new Error('redis down'));
    const load = jest.fn().mockResolvedValue({ id });
    await expect(cache.remember({ id }, load)).resolves.toEqual({ id });
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('troca geração para invalidar listas e itens sem enumerar chaves', async () => {
    await cache.invalidate();
    expect(redis.set).toHaveBeenCalledWith(
      'users:read:generation',
      expect.any(String),
    );
  });
});

describe('UsersReadService', () => {
  const query = {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(),
  };
  const model = {
    find: jest.fn(() => query),
    findOne: jest.fn(() => query),
    countDocuments: jest.fn(),
  };
  const cache = {
    remember: (_key: unknown, load: () => Promise<unknown>) => load(),
  };
  const service = new UsersReadService(
    model as unknown as Model<UserProjection>,
    cache as unknown as UserQueryCache,
  );
  beforeEach(() => {
    jest.clearAllMocks();
    model.find.mockReturnValue(query);
    model.findOne.mockReturnValue(query);
    for (const method of [
      query.select,
      query.sort,
      query.skip,
      query.limit,
      query.lean,
    ])
      method.mockReturnValue(query);
    query.exec.mockResolvedValue([
      {
        ...snapshot,
        _id: new Types.ObjectId(id),
        createdAt: new Date(snapshot.createdAt!),
        updatedAt: new Date(snapshot.updatedAt!),
      },
    ]);
    model.countDocuments.mockResolvedValue(1);
  });

  it('lista no modelo de leitura, com filtro, paginação e projeção de campos', async () => {
    const result = await service.findAll({
      search: 'a.*',
      status: 'ACTIVE',
      page: 2,
      limit: 5,
    });
    expect(result).toMatchObject({
      totalItems: 1,
      totalPages: 1,
      currentPage: 2,
      items: [{ id, name: 'Ana' }],
    });
    expect(model.find).toHaveBeenCalledWith({
      deleted: false,
      status: 'ACTIVE',
      $or: [{ name: /a\.\*/i }, { email: /a\.\*/i }],
    });
    expect(query.skip).toHaveBeenCalledWith(5);
    expect(query.select).toHaveBeenCalledWith(
      'name email status createdAt updatedAt',
    );
    expect(result.items[0]).not.toHaveProperty('revision');
  });

  it('ID inválido não acessa o banco', async () => {
    await expect(service.findOne('invalid')).rejects.toMatchObject({
      status: 404,
    });
    expect(model.findOne).not.toHaveBeenCalled();
  });

  it('retorna 404 quando projeção não está disponível ou foi excluída', async () => {
    query.exec.mockResolvedValue(null);
    await expect(service.findOne(id)).rejects.toMatchObject({ status: 404 });
    expect(model.findOne).toHaveBeenCalledWith({ _id: id, deleted: false });
  });
});
