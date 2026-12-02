import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { UserDocument } from './schemas/user.schema';
import { UsersService } from './users.service';

describe('UsersService account status', () => {
  let model: { findOneAndUpdate: jest.Mock; findById: jest.Mock };
  let service: UsersService;

  const user = {
    toObject: () => user,
    _id: { toString: () => '507f1f77bcf86cd799439011' },
    name: 'Maria',
    email: 'maria@example.com',
    status: 'INACTIVE',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-02-01T00:00:00.000Z'),
  };

  beforeEach(() => {
    model = {
      findOneAndUpdate: jest.fn().mockResolvedValue(user),
      findById: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue({
          tokenVersion: 4,
          deleted: false,
          status: 'INACTIVE',
        }),
      }),
    };
    service = new UsersService(
      model as unknown as Model<UserDocument>,
      { get: () => 4 } as unknown as ConfigService,
    );
  });

  it('deactivation revokes the refresh chain and invalidates access tokens', async () => {
    const result = await service.setStatus(
      '507f1f77bcf86cd799439011',
      'INACTIVE',
    );

    const [, update] = model.findOneAndUpdate.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ];
    expect(update['$unset']).toEqual({
      refreshTokenHash: 1,
      refreshTokenExpiresAt: 1,
      rotatedRefreshTokenHashes: 1,
      passwordResetTokenHash: 1,
      passwordResetExpiresAt: 1,
    });
    expect(update['$inc']).toEqual({ tokenVersion: 1, revision: 1 });
    expect(result).toMatchObject({
      id: '507f1f77bcf86cd799439011',
      status: 'INACTIVE',
    });
  });

  it('rejects an unknown user', async () => {
    model.findOneAndUpdate.mockResolvedValueOnce(null);

    await expect(service.setStatus('missing', 'ACTIVE')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('rejects JWT validation for deactivated users', async () => {
    await expect(
      service.getTokenVersion('507f1f77bcf86cd799439011'),
    ).resolves.toBeNull();
  });
});
