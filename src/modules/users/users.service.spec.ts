import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UsersService } from './users.service';
import { User } from './schemas/user.schema';

const mockUserDoc = {
  _id: '60d5ec49f1d2c81128d4e5f6',
  name: 'Ana Silva',
  email: 'ana.silva@exemplo.com',
  passwordHash: 'hash123',
  status: 'ACTIVE',
  createdAt: new Date(),
  updatedAt: new Date(),
  toObject() {
    return this;
  },
};

describe('UsersService', () => {
  let service: UsersService;
  let createdUserData: {
    name?: string;
    email?: string;
    passwordHash?: string;
    status?: string;
    roles?: string[];
  } = {};

  const mockQuery = {
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    exec: jest.fn(),
  };

  const mockModelMethods = {
    findOne: jest.fn(),
    find: jest.fn().mockReturnValue(mockQuery),
    findById: jest.fn(),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
    countDocuments: jest.fn(),
  };

  function MockUserModelConstructor(dto: {
    name?: string;
    email?: string;
    passwordHash?: string;
    status?: string;
    roles?: string[];
  }) {
    createdUserData = dto;
    return {
      name: dto.name ?? '',
      email: dto.email ?? '',
      passwordHash: dto.passwordHash ?? '',
      status: dto.status || 'ACTIVE',
      roles: dto.roles,
      save: jest.fn().mockResolvedValue(mockUserDoc),
    };
  }

  const MockUserModel = Object.assign(
    MockUserModelConstructor,
    mockModelMethods,
  );

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(4) },
        },
        {
          provide: getModelToken(User.name),
          useValue: MockUserModel,
        },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
    jest.clearAllMocks();
  });

  afterAll(async () => {
    jest.restoreAllMocks();
  });

  describe('create', () => {
    it('deve criar um utilizador com sucesso', async () => {
      mockModelMethods.findOne.mockResolvedValue(null);

      const result = await service.create({
        name: 'Ana Silva',
        email: 'ana.silva@exemplo.com',
        password: 'password123',
        status: 'ACTIVE',
      });

      expect(result).toHaveProperty('id', mockUserDoc._id);
      expect(result.email).toBe('ana.silva@exemplo.com');
      expect(createdUserData.roles).toEqual(['USER']);
    });

    it('deve lançar ConflictException se o e-mail já existir', async () => {
      mockModelMethods.findOne.mockResolvedValue(mockUserDoc);

      await expect(
        service.create({
          name: 'Ana Silva',
          email: 'ana.silva@exemplo.com',
          password: 'password123',
          status: 'ACTIVE',
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('update', () => {
    it('deve atualizar e retornar o utilizador', async () => {
      mockModelMethods.findOneAndUpdate.mockResolvedValue(mockUserDoc);

      const result = await service.update('60d5ec49f1d2c81128d4e5f6', {
        name: 'Nome Atualizado',
      });

      expect(result).toBeDefined();
    });

    it('deve lançar NotFoundException para ID de formato inválido', async () => {
      await expect(
        service.update('id-invalido', { name: 'Teste' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('deve lançar NotFoundException se o utilizador não for encontrado', async () => {
      mockModelMethods.findOneAndUpdate.mockResolvedValue(null);

      await expect(
        service.update('60d5ec49f1d2c81128d4e5f6', { name: 'Teste' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('softDeleteByAdmin', () => {
    const id = '60d5ec49f1d2c81128d4e5f6';

    it('marks the account deleted, revokes sessions and increments tokenVersion', async () => {
      mockModelMethods.updateOne.mockResolvedValue({ matchedCount: 1 });

      await expect(service.softDeleteByAdmin(id)).resolves.toBeUndefined();

      const [filter, update] = mockModelMethods.updateOne.mock.calls[0];
      expect(filter).toEqual({ _id: id, deleted: { $ne: true } });
      expect(update.$set).toMatchObject({
        deleted: true,
        status: 'INACTIVE',
        email: `deleted:${id}`,
        name: 'Deleted user',
      });
      expect(update.$unset).toEqual({
        passwordHash: 1,
        refreshTokenHash: 1,
        refreshTokenExpiresAt: 1,
        rotatedRefreshTokenHashes: 1,
        passwordResetTokenHash: 1,
        passwordResetExpiresAt: 1,
      });
      expect(update.$inc).toEqual({ tokenVersion: 1, revision: 1 });
    });

    it('rejects an invalid id', async () => {
      await expect(service.softDeleteByAdmin('id-invalido')).rejects.toThrow(
        NotFoundException,
      );
      expect(mockModelMethods.updateOne).not.toHaveBeenCalled();
    });

    it('rejects a missing or already deleted user', async () => {
      mockModelMethods.updateOne.mockResolvedValue({ matchedCount: 0 });

      await expect(service.softDeleteByAdmin(id)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('updateAdminFields', () => {
    const id = '60d5ec49f1d2c81128d4e5f6';

    it('updates role and status in one atomic write with session revocation', async () => {
      mockModelMethods.findOneAndUpdate.mockResolvedValue({
        ...mockUserDoc,
        roles: ['ADMIN'],
        status: 'INACTIVE',
        toObject() {
          return this;
        },
      });

      const result = await service.updateAdminFields(id, {
        role: 'ADMIN' as never,
        status: 'INACTIVE',
      });

      expect(result.status).toBe('INACTIVE');
      expect(mockModelMethods.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options] =
        mockModelMethods.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ _id: id, deleted: { $ne: true } });
      expect(update.$set).toMatchObject({
        roles: ['ADMIN'],
        status: 'INACTIVE',
        projectionPending: true,
      });
      expect(update.$unset).toEqual({
        refreshTokenHash: 1,
        refreshTokenExpiresAt: 1,
        rotatedRefreshTokenHashes: 1,
        passwordResetTokenHash: 1,
        passwordResetExpiresAt: 1,
      });
      expect(update.$inc).toEqual({ tokenVersion: 1, revision: 1 });
      expect(options).toMatchObject({ new: true, runValidators: true });
    });
  });

  describe('savePasswordResetToken', () => {
    const id = '60d5ec49f1d2c81128d4e5f6';

    it('returns true when a token is saved', async () => {
      mockModelMethods.updateOne.mockResolvedValue({ matchedCount: 1 });

      await expect(
        service.savePasswordResetToken(id, 'hash', new Date()),
      ).resolves.toBe(true);
    });

    it('returns false when the user is missing or deleted', async () => {
      mockModelMethods.updateOne.mockResolvedValue({ matchedCount: 0 });

      await expect(
        service.savePasswordResetToken(id, 'hash', new Date()),
      ).resolves.toBe(false);
    });
  });

  describe('remove', () => {
    it('deve remover o utilizador com sucesso e anonimizar os dados pessoais', async () => {
      mockModelMethods.updateOne.mockResolvedValue({ matchedCount: 1 });

      await expect(
        service.remove('60d5ec49f1d2c81128d4e5f6'),
      ).resolves.not.toThrow();

      const [filter, update] = mockModelMethods.updateOne.mock.calls[0];
      expect(filter).toEqual({
        _id: '60d5ec49f1d2c81128d4e5f6',
        deleted: { $ne: true },
      });
      expect(update.$set).toMatchObject({
        deleted: true,
        name: 'Deleted user',
        email: 'deleted:60d5ec49f1d2c81128d4e5f6',
        bio: '',
        company: '',
        timezone: '',
        preferences: {},
      });
    });

    it('deve lançar NotFoundException para ID de formato inválido', async () => {
      await expect(service.remove('id-invalido')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('deve lançar NotFoundException se nada for removido', async () => {
      mockModelMethods.updateOne.mockResolvedValue({ matchedCount: 0 });

      await expect(service.remove('60d5ec49f1d2c81128d4e5f6')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
