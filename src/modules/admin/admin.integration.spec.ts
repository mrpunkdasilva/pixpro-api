import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { AuditController } from '../audit/audit.controller';
import { AuditLog } from '../audit/audit.schema';
import { AuditService } from '../audit/audit.service';
import { EventPublisher } from '../events/event-publisher';
import { LocalPasswordResetInbox } from '../notifications/local-password-reset-inbox.service';
import { createValidationException } from '../shared/errors/validation-error.mapper';
import { Role } from '../users/enums/role.enum';
import { User } from '../users/schemas/user.schema';
import { UsersService } from '../users/users.service';
import { AdminMetricsController } from './admin-metrics.controller';
import { AdminMetricsService } from './admin-metrics.service';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';

const JWT_SECRET = 'admin-integration-secret-key';
const ADMIN_ID = '60d5ec49f1d2c81128d4e5f1';
const USER_ID = '60d5ec49f1d2c81128d4e5f2';
const SESSION_ID = '60d5ec49f1d2c81128d4e5f3';
const RESET_ID = '60d5ec49f1d2c81128d4e5f4';

type Row = Record<string, unknown>;

interface SingleQuery extends Promise<Row | null> {
  select(fields?: string): SingleQuery;
  lean(): Promise<Row | null>;
}

interface ListQuery {
  select(fields?: string): ListQuery;
  sort(value: unknown): ListQuery;
  skip(value: number): ListQuery;
  limit(value: number): ListQuery;
  lean(): ListQuery;
  exec(): Promise<Row[]>;
}

const matchesValue = (value: unknown, condition: unknown): boolean => {
  if (Array.isArray(value))
    return value.some((item) => matchesValue(item, condition));
  if (condition instanceof RegExp) return condition.test(String(value ?? ''));
  if (condition instanceof Date)
    return value instanceof Date && value.getTime() >= condition.getTime();
  if (condition && typeof condition === 'object') {
    const operator = condition as Record<string, unknown>;
    if ('$ne' in operator) return value !== operator['$ne'];
    if ('$gt' in operator)
      return (
        value instanceof Date &&
        value.getTime() > (operator['$gt'] as Date).getTime()
      );
    if ('$gte' in operator)
      return (
        value instanceof Date &&
        value.getTime() >= (operator['$gte'] as Date).getTime()
      );
    if ('$lte' in operator)
      return (
        value instanceof Date &&
        value.getTime() <= (operator['$lte'] as Date).getTime()
      );
    if ('$in' in operator)
      return (operator['$in'] as unknown[]).some((item) => item === value);
  }
  return value === condition;
};

const matches = (row: Row, filter: Record<string, unknown> = {}): boolean =>
  Object.entries(filter).every(([key, condition]) => {
    if (key === '$and')
      return (condition as Record<string, unknown>[]).every((item) =>
        matches(row, item),
      );
    if (key === '$or')
      return (condition as Record<string, unknown>[]).some((item) =>
        matches(row, item),
      );
    return matchesValue(row[key], condition);
  });

const singleQuery = (row: Row | null): SingleQuery => {
  const query = Promise.resolve(row) as SingleQuery;
  query.select = () => query;
  query.lean = () => Promise.resolve(row);
  return query;
};

const listQuery = (rows: Row[]): ListQuery => {
  const query = {} as ListQuery;
  query.select = () => query;
  query.sort = () => query;
  query.skip = () => query;
  query.limit = () => query;
  query.lean = () => query;
  query.exec = () => Promise.resolve(rows);
  return query;
};

const applyUpdate = (row: Row, update: Record<string, unknown>): void => {
  Object.assign(row, update['$set'] ?? {});
  for (const key of Object.keys(
    (update['$unset'] as Record<string, unknown> | undefined) ?? {},
  )) {
    delete row[key];
  }
  for (const [key, value] of Object.entries(
    (update['$inc'] as Record<string, unknown> | undefined) ?? {},
  )) {
    row[key] = Number(row[key] ?? 0) + Number(value);
  }
  for (const [key, value] of Object.entries(
    (update['$push'] as Record<string, unknown> | undefined) ?? {},
  )) {
    const push = value as { $each?: unknown[]; $slice?: number };
    const previous = Array.isArray(row[key]) ? (row[key] as unknown[]) : [];
    const next = [...previous, ...(push.$each ?? [])];
    row[key] = push.$slice ? next.slice(push.$slice) : next;
  }
};

const userRows = new Map<string, Row>();

const withUserId = (row: Row): Row => ({
  ...row,
  _id: { toString: () => String(row['_id']) },
});

const findUserRow = (filter: Record<string, unknown>): Row | undefined =>
  [...userRows.values()].find((row) => matches(row, filter));

class FakeUserModel {
  constructor(data: Row) {
    Object.assign(this, data);
  }

  save(): Promise<Row> {
    return Promise.resolve(this as unknown as Row);
  }
}

Object.assign(FakeUserModel, {
  findById: jest.fn((id: string) => ({
    select: () => ({
      lean: () => {
        const row = [...userRows.values()].find(
          (candidate) =>
            String(candidate['_id']).toLowerCase() === String(id).toLowerCase(),
        );
        return Promise.resolve(row ? withUserId(row) : null);
      },
    }),
  })),
  findOne: jest.fn((filter: Record<string, unknown> = {}) => {
    const row = findUserRow(filter);
    return singleQuery(row ? withUserId(row) : null);
  }),
  find: jest.fn((filter: Record<string, unknown> = {}) =>
    listQuery(
      [...userRows.values()]
        .filter((row) => matches(row, filter))
        .map(withUserId),
    ),
  ),
  countDocuments: jest.fn(
    (filter: Record<string, unknown> = {}) =>
      [...userRows.values()].filter((row) => matches(row, filter)).length,
  ),
  findOneAndUpdate: jest.fn(
    async (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ) => {
      const row = findUserRow(filter);
      if (!row) return null;
      applyUpdate(row, update);
      return {
        ...row,
        _id: { toString: () => String(row['_id']) },
        toObject: () => ({ ...row }),
      };
    },
  ),
  updateOne: jest.fn(
    async (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ) => {
      const row = findUserRow(filter);
      if (!row) return { matchedCount: 0 };
      applyUpdate(row, update);
      return { matchedCount: 1 };
    },
  ),
});

const auditRows: Row[] = [];

class FakeAuditModel {
  constructor(data: Row) {
    Object.assign(this, data, {
      _id: `audit-${auditRows.length + 1}`,
      createdAt: new Date(),
    });
  }

  save(): Promise<Row> {
    auditRows.push({ ...(this as unknown as Row) });
    return Promise.resolve(this as unknown as Row);
  }
}

const withAuditId = (row: Row, index: number): Row => ({
  ...row,
  _id: { toString: () => String(row['_id'] ?? `audit-${index + 1}`) },
});

Object.assign(FakeAuditModel, {
  find: jest.fn((filter: Record<string, unknown> = {}) =>
    listQuery(
      auditRows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => matches(row, filter))
        .map(({ row, index }) => withAuditId(row, index)),
    ),
  ),
  countDocuments: jest.fn(
    (filter: Record<string, unknown> = {}) =>
      auditRows.filter((row) => matches(row, filter)).length,
  ),
});

const METRICS = {
  period: {
    days: 30,
    from: '2026-10-28T00:00:00.000Z',
    to: '2026-11-27T00:00:00.000Z',
    previousFrom: '2026-09-28T00:00:00.000Z',
    previousTo: '2026-10-28T00:00:00.000Z',
  },
  users: { current: 10, previous: 4 },
  projects: { current: 5, previous: 2 },
  images: { current: 3, previous: 5 },
  jobs: { current: 6, previous: 4 },
  storageBytes: { current: 4096, previous: 1024 },
  errorRate: { current: 33.33, previous: 40 },
  jobFailureRate: { current: 16.67, previous: 50 },
  totalUsers: 12,
  activeUsers: 9,
  totalProjects: 7,
  totalImages: 8,
  totalStorageBytes: 8192,
  jobsToday: 4,
  failureRate: 25,
  averageProcessingTimeSeconds: 12.5,
};

describe('/api/admin canonical operations (integration)', () => {
  let app: NestExpressApplication;
  let usersService: UsersService;
  const jwt = new JwtService({ secret: JWT_SECRET });
  const events = { publish: jest.fn().mockResolvedValue(undefined) };
  const inbox = { deliver: jest.fn().mockResolvedValue(undefined) };
  const metrics = { getMetrics: jest.fn().mockResolvedValue(METRICS) };
  const token = (role: Role) =>
    jwt.sign({
      sub: ADMIN_ID,
      email: 'admin@example.com',
      roles: [role],
      tokenVersion: 0,
    });

  const seedUser = (id: string, email: string, overrides: Row = {}) => {
    userRows.set(id, {
      _id: id,
      name: 'Maria Silva',
      email,
      passwordHash: 'hash',
      roles: [Role.USER],
      status: 'ACTIVE',
      deleted: false,
      tokenVersion: 0,
      revision: 1,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-02-01T00:00:00.000Z'),
      ...overrides,
    });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        AdminUsersController,
        AdminMetricsController,
        AuditController,
      ],
      providers: [
        AdminUsersService,
        AuditService,
        UsersService,
        Reflector,
        JwtStrategy,
        { provide: AdminMetricsService, useValue: metrics },
        { provide: EventPublisher, useValue: events },
        { provide: LocalPasswordResetInbox, useValue: inbox },
        { provide: ConfigService, useValue: new ConfigService({ JWT_SECRET }) },
        { provide: getModelToken(User.name), useValue: FakeUserModel },
        { provide: getModelToken(AuditLog.name), useValue: FakeAuditModel },
      ],
    }).compile();

    usersService = moduleRef.get(UsersService);
    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
        exceptionFactory: createValidationException,
      }),
    );
    await app.init();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    auditRows.length = 0;
    userRows.clear();
    seedUser(ADMIN_ID, 'admin@example.com', { roles: [Role.ADMIN] });
    seedUser(USER_ID, 'maria@example.com');
    seedUser(SESSION_ID, 'session@example.com', {
      refreshTokenHash: 'current-hash',
      refreshTokenExpiresAt: new Date(Date.now() + 60_000),
      rotatedRefreshTokenHashes: ['old-hash'],
      passwordResetTokenHash: 'reset-hash',
      passwordResetExpiresAt: new Date(Date.now() + 60_000),
    });
    seedUser(RESET_ID, 'reset@example.com');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('audits canonical role and status updates and exposes them through /admin/audit', async () => {
    await request(app.getHttpServer())
      .patch(`/api/admin/users/${USER_ID}`)
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .send({ role: Role.ADMIN, status: 'INACTIVE' })
      .expect(200);

    expect(userRows.get(USER_ID)).toMatchObject({
      roles: [Role.ADMIN],
      status: 'INACTIVE',
      tokenVersion: 1,
    });

    const response = await request(app.getHttpServer())
      .get('/api/admin/audit')
      .query({ action: 'admin.user', target: 'maria@example.com' })
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(200);

    const actions = (response.body.items as Row[]).map(
      (entry) => entry['action'],
    );
    expect(actions).toEqual(
      expect.arrayContaining([
        'admin.user.role_changed',
        'admin.user.deactivated',
      ]),
    );
    expect(response.body.totalItems).toBe(2);
  });

  it('returns 409 with the current status for self-protection on every route', async () => {
    const attempts = [
      () =>
        request(app.getHttpServer())
          .patch(`/api/admin/users/${ADMIN_ID}`)
          .send({ status: 'INACTIVE' }),
      () =>
        request(app.getHttpServer())
          .patch(`/api/admin/users/${ADMIN_ID}/status`)
          .send({ status: 'INACTIVE' }),
      () =>
        request(app.getHttpServer())
          .patch(`/api/admin/users/${ADMIN_ID}/role`)
          .send({ role: Role.USER }),
      () => request(app.getHttpServer()).delete(`/api/admin/users/${ADMIN_ID}`),
    ];

    for (const attempt of attempts) {
      const response = await attempt()
        .auth(token(Role.ADMIN), { type: 'bearer' })
        .expect(409);
      expect(response.body).toMatchObject({
        code: 'admin_user_self_action_forbidden',
        status: 'ACTIVE',
      });
    }
    expect(auditRows).toHaveLength(0);
  });

  it('soft-deletes an account, revokes every session and blocks login/refresh', async () => {
    const before = await usersService.findAuthByEmail('session@example.com');
    expect(before).not.toBeNull();
    expect(
      await usersService.rotateRefreshToken(
        'current-hash',
        'next-hash',
        new Date(Date.now() + 60_000),
      ),
    ).not.toBeNull();

    await request(app.getHttpServer())
      .delete(`/api/admin/users/${SESSION_ID}`)
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(204);

    const stored = userRows.get(SESSION_ID) ?? {};
    expect(stored).toMatchObject({
      deleted: true,
      status: 'INACTIVE',
      tokenVersion: 1,
    });
    for (const field of [
      'refreshTokenHash',
      'refreshTokenExpiresAt',
      'rotatedRefreshTokenHashes',
      'passwordResetTokenHash',
      'passwordResetExpiresAt',
    ]) {
      expect(stored).not.toHaveProperty(field);
    }
    await expect(
      usersService.findAuthByEmail('session@example.com'),
    ).resolves.toBeNull();
    await expect(
      usersService.rotateRefreshToken(
        'next-hash',
        'another-hash',
        new Date(Date.now() + 60_000),
      ),
    ).resolves.toBeNull();
    await expect(usersService.getTokenVersion(SESSION_ID)).resolves.toBeNull();
    expect(auditRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'admin.user.deleted' }),
      ]),
    );
  });

  it('dispatches the reset email and audits the canonical reset without secrets', async () => {
    await request(app.getHttpServer())
      .post(`/api/admin/users/${RESET_ID}/reset-password`)
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(202);

    expect(events.publish).toHaveBeenCalledWith(
      'users',
      expect.objectContaining({
        type: 'user.password-reset-requested',
        email: 'reset@example.com',
      }),
    );
    expect(inbox.deliver).toHaveBeenCalledWith(
      'reset@example.com',
      expect.any(String),
    );
    const rawToken = String(inbox.deliver.mock.calls[0][1]);
    expect(JSON.stringify(auditRows)).not.toContain(rawToken);
    expect(auditRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'admin.user.password_reset_requested',
          actorEmail: 'admin@example.com',
          targetEmail: 'reset@example.com',
        }),
      ]),
    );
  });

  it('returns the flat metrics fields alongside the compatibility shape', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/admin/metrics')
      .auth(token(Role.ADMIN), { type: 'bearer' })
      .expect(200);

    expect(response.body).toEqual(METRICS);
    for (const key of [
      'users',
      'projects',
      'images',
      'jobs',
      'storageBytes',
      'errorRate',
      'jobFailureRate',
    ]) {
      const bucket = response.body[key] as Row;
      for (const nested of Object.values(bucket)) {
        expect(typeof nested).toBe('number');
      }
    }
    for (const key of [
      'totalUsers',
      'activeUsers',
      'totalProjects',
      'totalImages',
      'totalStorageBytes',
      'jobsToday',
      'failureRate',
      'averageProcessingTimeSeconds',
    ]) {
      expect(typeof response.body[key]).toBe('number');
    }
  });

  it('returns 403 for a USER and 401 without a token on every admin route', async () => {
    const routes = [
      () => request(app.getHttpServer()).get('/api/admin/users'),
      () =>
        request(app.getHttpServer())
          .patch(`/api/admin/users/${USER_ID}`)
          .send({ status: 'ACTIVE' }),
      () =>
        request(app.getHttpServer())
          .patch(`/api/admin/users/${USER_ID}/role`)
          .send({ role: 'ADMIN' }),
      () =>
        request(app.getHttpServer())
          .patch(`/api/admin/users/${USER_ID}/status`)
          .send({ status: 'ACTIVE' }),
      () => request(app.getHttpServer()).delete(`/api/admin/users/${USER_ID}`),
      () =>
        request(app.getHttpServer()).post(
          `/api/admin/users/${USER_ID}/reset-password`,
        ),
      () =>
        request(app.getHttpServer()).post(
          `/api/admin/users/${USER_ID}/password-reset`,
        ),
      () =>
        request(app.getHttpServer()).get(`/api/admin/users/${USER_ID}/audit`),
      () => request(app.getHttpServer()).get('/api/admin/metrics'),
      () => request(app.getHttpServer()).get('/api/admin/audit'),
    ];

    for (const route of routes) {
      await route().auth(token(Role.USER), { type: 'bearer' }).expect(403);
      await route().expect(401);
    }
    expect(auditRows).toHaveLength(0);
  });
});
