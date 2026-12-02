import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Model } from 'mongoose';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { EventPublisher } from '../events/event-publisher';
import { LocalPasswordResetInbox } from '../notifications/local-password-reset-inbox.service';
import { Role } from '../users/enums/role.enum';
import type { UserDocument } from '../users/schemas/user.schema';
import { UsersService } from '../users/users.service';
import { AuditService } from '../audit/audit.service';
import { AdminUsersService } from './admin-users.service';
import { QueryAdminUsersDto } from './dto/query-admin-users.dto';

const ACTOR: AuthUser = {
  id: 'admin-1',
  email: 'admin@example.com',
  roles: [Role.ADMIN],
  tokenVersion: 0,
};

const USER = {
  _id: { toString: () => 'u-1' },
  name: 'Maria Silva',
  email: 'maria@example.com',
  roles: [Role.USER],
  status: 'ACTIVE',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-02-01T00:00:00.000Z'),
};

const findChain = (rows: unknown[]) => {
  const chain = {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(rows),
  };
  return chain;
};

const findByIdChain = (row: unknown) => ({
  select: jest.fn().mockReturnThis(),
  lean: jest.fn().mockResolvedValue(row),
});

describe('AdminUsersService', () => {
  let service: AdminUsersService;
  let model: {
    find: jest.Mock;
    findById: jest.Mock;
    countDocuments: jest.Mock;
  };
  let users: {
    updateRoles: jest.Mock;
    setStatus: jest.Mock;
    updateAdminFields: jest.Mock;
    softDeleteByAdmin: jest.Mock;
    savePasswordResetToken: jest.Mock;
  };
  let audit: { record: jest.Mock; listByTarget: jest.Mock };
  let events: { publish: jest.Mock };
  let inbox: { deliver: jest.Mock };

  beforeEach(() => {
    model = {
      find: jest.fn().mockReturnValue(findChain([USER])),
      findById: jest.fn().mockReturnValue(findByIdChain(USER)),
      countDocuments: jest.fn().mockResolvedValue(12),
    };
    users = {
      updateRoles: jest.fn().mockResolvedValue({
        id: 'u-1',
        name: USER.name,
        email: USER.email,
        roles: [Role.ADMIN],
        status: USER.status,
        createdAt: USER.createdAt.toISOString(),
        updatedAt: USER.updatedAt.toISOString(),
      }),
      setStatus: jest.fn().mockResolvedValue({
        id: 'u-1',
        name: USER.name,
        email: USER.email,
        roles: USER.roles,
        status: 'INACTIVE',
        createdAt: USER.createdAt.toISOString(),
        updatedAt: USER.updatedAt.toISOString(),
      }),
      updateAdminFields: jest.fn().mockImplementation((_id, dto) =>
        Promise.resolve({
          id: 'u-1',
          name: USER.name,
          email: USER.email,
          roles: dto.role ? [dto.role] : USER.roles,
          status: dto.status ?? USER.status,
          createdAt: USER.createdAt.toISOString(),
          updatedAt: USER.updatedAt.toISOString(),
        }),
      ),
      softDeleteByAdmin: jest.fn().mockResolvedValue(undefined),
      savePasswordResetToken: jest.fn().mockResolvedValue(true),
    };
    audit = {
      record: jest.fn().mockResolvedValue(undefined),
      listByTarget: jest.fn().mockResolvedValue({
        items: [],
        totalItems: 0,
        totalPages: 1,
        currentPage: 1,
      }),
    };
    events = { publish: jest.fn().mockResolvedValue(undefined) };
    inbox = { deliver: jest.fn().mockResolvedValue(undefined) };

    service = new AdminUsersService(
      model as unknown as Model<UserDocument>,
      users as unknown as UsersService,
      audit as unknown as AuditService,
      events as unknown as EventPublisher,
      inbox as unknown as LocalPasswordResetInbox,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('lists users with safe filters and a pagination envelope', async () => {
    const query = Object.assign(new QueryAdminUsersDto(), {
      search: 'maria',
      role: Role.USER,
      status: 'ACTIVE',
      page: 2,
      limit: 10,
    });

    const result = await service.list(query);

    const filter = model.find.mock.calls[0][0] as Record<string, unknown>;
    expect(filter['deleted']).toBe(false);
    expect(filter['roles']).toBe(Role.USER);
    expect(filter['status']).toBe('ACTIVE');
    expect((filter['search'] as RegExp).test('Maria Silva')).toBe(true);
    expect(result).toEqual({
      items: [
        {
          id: 'u-1',
          name: 'Maria Silva',
          email: 'maria@example.com',
          roles: [Role.USER],
          status: 'ACTIVE',
          createdAt: USER.createdAt.toISOString(),
          updatedAt: USER.updatedAt.toISOString(),
        },
      ],
      totalItems: 12,
      totalPages: 2,
      currentPage: 2,
    });
  });

  it('changes a role and records the audit trail', async () => {
    const result = await service.changeRole('u-1', Role.ADMIN, ACTOR);

    expect(users.updateAdminFields).toHaveBeenCalledWith('u-1', {
      role: Role.ADMIN,
      status: undefined,
    });
    expect(audit.record).toHaveBeenCalledWith({
      actorId: ACTOR.id,
      actorEmail: ACTOR.email,
      action: 'admin.user.role_changed',
      targetId: 'u-1',
      targetEmail: USER.email,
      metadata: { from: Role.USER, to: Role.ADMIN },
    });
    expect(result.roles).toEqual([Role.ADMIN]);
  });

  it('changes status, revokes sessions and records the audit trail', async () => {
    const result = await service.setStatus('u-1', 'INACTIVE', ACTOR);

    expect(users.updateAdminFields).toHaveBeenCalledWith('u-1', {
      role: undefined,
      status: 'INACTIVE',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.user.deactivated',
        targetId: 'u-1',
        metadata: { from: 'ACTIVE', to: 'INACTIVE' },
      }),
    );
    expect(result.status).toBe('INACTIVE');
  });

  it('updates role and status together with one update and two audits', async () => {
    const result = await service.update(
      'u-1',
      { role: Role.ADMIN, status: 'INACTIVE' },
      ACTOR,
    );

    expect(users.updateAdminFields).toHaveBeenCalledTimes(1);
    expect(users.updateAdminFields).toHaveBeenCalledWith('u-1', {
      role: Role.ADMIN,
      status: 'INACTIVE',
    });
    expect(users.updateRoles).not.toHaveBeenCalled();
    expect(users.setStatus).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledTimes(2);
    expect(audit.record).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        action: 'admin.user.role_changed',
        metadata: { from: Role.USER, to: Role.ADMIN },
      }),
    );
    expect(audit.record).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        action: 'admin.user.deactivated',
        metadata: { from: 'ACTIVE', to: 'INACTIVE' },
      }),
    );
    expect(result.status).toBe('INACTIVE');
  });

  it('rejects an empty update payload', async () => {
    await expect(service.update('u-1', {}, ACTOR)).rejects.toThrow(
      BadRequestException,
    );
    expect(users.updateAdminFields).not.toHaveBeenCalled();
  });

  it('refuses self-deactivation with a 409 contract', async () => {
    model.findById.mockReturnValueOnce(
      findByIdChain({ ...USER, _id: { toString: () => ACTOR.id } }),
    );
    await expect(
      service.setStatus(ACTOR.id, 'INACTIVE', ACTOR),
    ).rejects.toMatchObject({
      response: {
        code: 'admin_user_self_action_forbidden',
        status: USER.status,
        currentStatus: USER.status,
      },
      status: 409,
    });
    expect(users.updateAdminFields).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses self-demotion through the role alias', async () => {
    model.findById.mockReturnValueOnce(
      findByIdChain({ ...USER, _id: { toString: () => ACTOR.id } }),
    );
    await expect(
      service.changeRole(ACTOR.id, Role.USER, ACTOR),
    ).rejects.toThrow(ConflictException);
    expect(users.updateAdminFields).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('refuses uppercase self-update and self-delete before mutating', async () => {
    const upperActorId = ACTOR.id.toUpperCase();
    const upperActor: AuthUser = { ...ACTOR, id: upperActorId };
    model.findById.mockReturnValue(
      findByIdChain({ ...USER, _id: { toString: () => ACTOR.id } }),
    );

    for (const action of [
      () => service.update(ACTOR.id, { status: 'INACTIVE' }, upperActor),
      () => service.changeRole(ACTOR.id, Role.USER, upperActor),
      () => service.setStatus(ACTOR.id, 'INACTIVE', upperActor),
      () => service.deleteUser(ACTOR.id, upperActor),
    ]) {
      await expect(action()).rejects.toMatchObject({
        response: { code: 'admin_user_self_action_forbidden' },
        status: 409,
      });
    }

    expect(users.updateAdminFields).not.toHaveBeenCalled();
    expect(users.softDeleteByAdmin).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('soft-deletes another account and audits the action', async () => {
    await expect(service.deleteUser('u-1', ACTOR)).resolves.toBeUndefined();

    expect(users.softDeleteByAdmin).toHaveBeenCalledWith('u-1');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.user.deleted',
        targetId: 'u-1',
        targetEmail: USER.email,
        metadata: { deleted: true },
      }),
    );
  });

  it('refuses self-deletion with a 409 contract', async () => {
    model.findById.mockReturnValueOnce(
      findByIdChain({ ...USER, _id: { toString: () => ACTOR.id } }),
    );
    await expect(service.deleteUser(ACTOR.id, ACTOR)).rejects.toThrow(
      ConflictException,
    );
    expect(users.softDeleteByAdmin).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('issues a reset token, delivers it and records the audit trail', async () => {
    jest
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse('2026-11-26T12:00:00.000Z'));

    await service.requestPasswordReset('u-1', ACTOR);

    const [, payload] = events.publish.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    const token = payload['token'] as string;
    const expectedHash = createHash('sha256').update(token).digest('hex');

    expect(events.publish).toHaveBeenCalledWith(
      'users',
      expect.objectContaining({
        type: 'user.password-reset-requested',
        email: USER.email,
      }),
    );
    expect(users.savePasswordResetToken).toHaveBeenCalledWith(
      'u-1',
      expectedHash,
      new Date(Date.parse('2026-11-26T12:30:00.000Z')),
    );
    expect(inbox.deliver).toHaveBeenCalledWith(USER.email, token);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.user.password_reset_requested',
        metadata: { requestedBy: ACTOR.email },
      }),
    );
    expect(audit.record).not.toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ token }) }),
    );
  });

  it('rejects a reset for an unknown user', async () => {
    model.findById.mockReturnValueOnce(findByIdChain(null));

    await expect(
      service.requestPasswordReset('missing', ACTOR),
    ).rejects.toThrow(NotFoundException);
    expect(users.savePasswordResetToken).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('rejects actions on soft-deleted users', async () => {
    model.findById.mockReturnValueOnce(
      findByIdChain({ ...USER, deleted: true }),
    );

    await expect(service.requestPasswordReset('u-1', ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    expect(users.savePasswordResetToken).not.toHaveBeenCalled();
  });

  it('rejects a reset when the token could not be saved', async () => {
    users.savePasswordResetToken.mockResolvedValueOnce(false);

    await expect(service.requestPasswordReset('u-1', ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    expect(events.publish).not.toHaveBeenCalled();
    expect(inbox.deliver).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('returns the target audit page unchanged', async () => {
    const page = {
      items: [
        {
          id: 'a-1',
          actor: ACTOR.email,
          action: 'admin.user.role_changed',
          target: USER.email,
          details: 'from=USER; to=ADMIN',
          createdAt: '2026-11-26T12:00:00.000Z',
        },
      ],
      totalItems: 1,
      totalPages: 1,
      currentPage: 1,
    };
    audit.listByTarget.mockResolvedValueOnce(page);

    await expect(service.listAudit('u-1', 1, 10)).resolves.toEqual(page);
    expect(audit.listByTarget).toHaveBeenCalledWith('u-1', 1, 10);
  });
});
