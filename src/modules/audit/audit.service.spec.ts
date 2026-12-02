import { Model } from 'mongoose';
import { AuditLog, AuditLogDocument } from './audit.schema';
import { AuditService } from './audit.service';

const ROW = {
  _id: { toString: () => 'audit-1' },
  actorId: 'admin-1',
  actorEmail: 'admin@example.com',
  action: 'auth.login_succeeded',
  targetId: 'user-1',
  targetEmail: 'maria@example.com',
  targetDisplay: 'maria@example.com',
  targetType: 'user',
  metadata: { from: 'USER', accessToken: 'secret-token' },
  correlationId: 'corr-1',
  occurredAt: new Date('2026-11-26T12:00:00.000Z'),
  createdAt: new Date('2026-11-26T12:00:00.000Z'),
};

describe('AuditService', () => {
  let service: AuditService;
  let saved: Record<string, unknown>;
  let find: jest.Mock;
  let countDocuments: jest.Mock;
  let model: jest.Mock & {
    find: jest.Mock;
    countDocuments: jest.Mock;
  };

  beforeEach(() => {
    saved = {};
    find = jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([ROW]),
    });
    countDocuments = jest.fn().mockResolvedValue(12);
    model = jest.fn().mockImplementation((doc: Record<string, unknown>) => {
      saved = doc;
      return { save: jest.fn().mockResolvedValue(doc) };
    }) as unknown as jest.Mock & {
      find: jest.Mock;
      countDocuments: jest.Mock;
    };
    model.find = find;
    model.countDocuments = countDocuments;
    service = new AuditService(model as unknown as Model<AuditLogDocument>);
  });

  it('persists redacted metadata', async () => {
    await service.record({
      actorId: 'admin-1',
      actorEmail: 'admin@example.com',
      action: 'auth.login_succeeded',
      targetId: 'user-1',
      targetEmail: 'maria@example.com',
      metadata: { password: 'plain', safe: 'ok' },
    });

    expect(saved.metadata).toEqual({ password: '[REDACTED]', safe: 'ok' });
    expect(saved.occurredAt).toBeInstanceOf(Date);
  });

  it('searches by actor, action, target, period and pagination', async () => {
    const page = await service.search({
      actor: 'admin@example.com',
      action: 'auth.login',
      target: 'maria',
      from: '2026-11-01T00:00:00.000Z',
      to: '2026-11-30T00:00:00.000Z',
      page: 2,
      limit: 10,
    });

    const filter = find.mock.calls[0][0] as {
      $and: Array<Record<string, unknown>>;
    };
    expect(filter.$and).toHaveLength(4);
    const actorPattern = (
      filter.$and[0] as { $or: Array<{ actorEmail: RegExp }> }
    ).$or[1].actorEmail;
    expect(actorPattern.test('admin@example.com')).toBe(true);
    expect(actorPattern.test('plain')).toBe(false);
    expect(page.totalItems).toBe(12);
    expect(page.totalPages).toBe(2);
    expect(page.currentPage).toBe(2);
    expect(page.items[0]).toMatchObject({
      id: 'audit-1',
      actor: 'admin@example.com',
      action: 'auth.login_succeeded',
      target: 'maria@example.com',
      targetType: 'user',
      occurredAt: '2026-11-26T12:00:00.000Z',
    });
    expect(page.items[0].metadata).toEqual({
      from: 'USER',
      accessToken: '[REDACTED]',
    });
    expect(page.items[0].details).toContain('accessToken=[REDACTED]');
  });

  it('keeps the US-087 target-history contract', async () => {
    const page = await service.listByTarget('user-1', 1, 5);

    expect(find).toHaveBeenCalled();
    expect(page.items).toHaveLength(1);
    expect(page.items[0].target).toBe('maria@example.com');
  });

  it('returns an empty first page when there are no entries', async () => {
    find.mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    });
    countDocuments.mockResolvedValue(0);

    const page = await service.search({
      actor: undefined,
      action: undefined,
      target: undefined,
      from: undefined,
      to: undefined,
      page: 1,
      limit: 10,
    });

    expect(page).toEqual({
      items: [],
      totalItems: 0,
      totalPages: 1,
      currentPage: 1,
    });
    expect(AuditLog.name).toBe('AuditLog');
  });
});
