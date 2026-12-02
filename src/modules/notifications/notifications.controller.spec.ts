import { Test } from '@nestjs/testing';

import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

describe('NotificationsController', () => {
  let controller: NotificationsController;
  const page = {
    items: [],
    page: 1,
    limit: 10,
    total: 0,
    retentionDays: 30,
    unreadCount: 0,
  };
  const service = {
    list: jest.fn().mockResolvedValue(page),
    listSince: jest.fn().mockResolvedValue(page),
  };
  const user: AuthUser = {
    id: 'user-1',
    email: 'user@example.com',
    roles: [Role.USER],
    tokenVersion: 0,
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      controllers: [NotificationsController],
      providers: [{ provide: NotificationsService, useValue: service }],
    }).compile();
    controller = module.get(NotificationsController);
  });

  it('lists the caller history with the validated filters', async () => {
    const query = { page: 2, limit: 8, kind: 'processing.completed' as const };

    await expect(controller.list(query, user)).resolves.toBe(page);
    expect(service.list).toHaveBeenCalledWith('user-1', query);
    expect(service.listSince).not.toHaveBeenCalled();
  });

  it('uses the reconnect cursor when since is present', async () => {
    const query = { page: 1, limit: 10, since: 'cursor-1' };

    await controller.list(query, user);
    expect(service.listSince).toHaveBeenCalledWith('user-1', 'cursor-1', query);
    expect(service.list).not.toHaveBeenCalled();
  });
});
