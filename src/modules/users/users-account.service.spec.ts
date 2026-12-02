import { HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { randomBytes, scryptSync } from 'node:crypto';
import type { Model } from 'mongoose';
import { Role } from './enums/role.enum';
import type { UserDocument } from './schemas/user.schema';
import { UsersService } from './users.service';

const ID = '507f1f77bcf86cd799439011';
const PASSWORD = 'Senha1234';
const NEW_PASSWORD = 'NovaSenha5678';

const scryptHash = (password: string) => {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
};

describe('UsersService account settings', () => {
  let service: UsersService;
  let doc: Record<string, unknown>;
  let model: {
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
    updateOne: jest.Mock;
  };
  let configGet: jest.Mock;

  const queryOf = (value: unknown) => {
    const query = Promise.resolve(value) as Promise<unknown> & {
      select: jest.Mock;
    };
    query.select = jest.fn().mockResolvedValue(value);
    return query;
  };

  beforeEach(async () => {
    configGet = jest.fn().mockReturnValue(4);
    const passwordHash = await bcrypt.hash(PASSWORD, 4);

    const applySet = (
      base: Record<string, unknown>,
      set: Record<string, unknown>,
    ) => {
      const next = { ...base };
      for (const [key, value] of Object.entries(set)) {
        if (key.startsWith('preferences.')) {
          next.preferences = {
            ...(next.preferences as Record<string, unknown>),
            [key.slice('preferences.'.length)]: value,
          };
        } else {
          next[key] = value;
        }
      }
      next.toObject = () => next;
      return next;
    };

    doc = {
      _id: ID,
      name: 'Ana Silva',
      email: 'ana.silva@exemplo.com',
      bio: '',
      company: '',
      timezone: 'America/Sao_Paulo',
      roles: [Role.USER],
      status: 'ACTIVE',
      deleted: false,
      passwordHash,
      tokenVersion: 2,
      revision: 3,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      preferences: {
        language: 'pt-BR',
        theme: 'system',
        emailNotifications: true,
        processingNotifications: true,
        productUpdates: false,
      },
      toObject() {
        return this;
      },
    };
    doc.select = jest.fn().mockResolvedValue(doc);

    model = {
      findOne: jest.fn().mockImplementation((filter) => {
        const value =
          filter?._id && typeof filter._id === 'object' && '$ne' in filter._id
            ? null
            : doc;
        return queryOf(value);
      }),
      findOneAndUpdate: jest
        .fn()
        .mockImplementation((_filter, update) =>
          Promise.resolve(
            applySet(doc, update.$set as Record<string, unknown>),
          ),
        ),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    service = new UsersService(
      model as unknown as Model<UserDocument>,
      { get: configGet } as unknown as ConfigService,
    );
  });

  describe('getProfile', () => {
    it('devolve o perfil do modelo de escrita com papel minúsculo e datas ISO', async () => {
      const profile = await service.getProfile(ID);

      expect(profile).toEqual({
        id: ID,
        name: 'Ana Silva',
        email: 'ana.silva@exemplo.com',
        role: 'user',
        bio: '',
        company: '',
        timezone: 'America/Sao_Paulo',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      expect(model.findOne).toHaveBeenCalledWith({
        _id: ID,
        deleted: { $ne: true },
      });
    });

    it('rejeita id inválido', async () => {
      await expect(service.getProfile('invalido')).rejects.toThrow(
        'Usuário não encontrado.',
      );
    });
  });

  describe('updateProfile', () => {
    it('normaliza e-mail e atualiza somente os campos enviados', async () => {
      const profile = await service.updateProfile(ID, {
        email: '  Novo@Exemplo.COM  ',
        bio: 'Minha bio',
      });

      const [, update] = model.findOneAndUpdate.mock.calls[0];
      expect(update).toEqual({
        $set: { email: 'novo@exemplo.com', bio: 'Minha bio' },
      });
      expect(update.$set.name).toBeUndefined();
      expect(update.$inc).toBeUndefined();
      expect(profile.email).toBe('novo@exemplo.com');
    });

    it('retorna 409 com code email_taken para e-mail já usado', async () => {
      model.findOne.mockResolvedValueOnce(doc);

      await expect(
        service.updateProfile(ID, { email: 'ana.silva@exemplo.com' }),
      ).rejects.toMatchObject({
        response: { message: 'E-mail já cadastrado.', code: 'email_taken' },
      });
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('mapeia erro 11000 do Mongo para 409 com code email_taken', async () => {
      model.findOne.mockResolvedValueOnce(null);
      model.findOneAndUpdate.mockRejectedValueOnce({ code: 11000 });

      await expect(
        service.updateProfile(ID, { email: 'nova@exemplo.com' }),
      ).rejects.toMatchObject({
        response: { message: 'E-mail já cadastrado.', code: 'email_taken' },
      });
    });
  });

  describe('changePassword', () => {
    it('rejeita senha atual errada com 401 genérico', async () => {
      await expect(
        service.changePassword(ID, {
          currentPassword: 'Errada123',
          newPassword: NEW_PASSWORD,
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        response: {
          message: 'Credenciais inválidas.',
          code: 'invalid_current_password',
        },
      });
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('devolve 401 genérico quando a troca concorrente não encontra o documento', async () => {
      model.findOneAndUpdate.mockResolvedValueOnce(null);

      await expect(
        service.changePassword(ID, {
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        response: {
          message: 'Credenciais inválidas.',
          code: 'invalid_current_password',
        },
      });
    });

    it('valida hash bcrypt e scrypt da senha atual', async () => {
      await expect(
        service.changePassword(ID, {
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
        }),
      ).resolves.toBeUndefined();

      doc.passwordHash = scryptHash(PASSWORD);
      await expect(
        service.changePassword(ID, {
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
        }),
      ).resolves.toBeUndefined();
    });

    it('usa bcrypt com BCRYPT_COST, incrementa versão e limpa cadeias', async () => {
      await service.changePassword(ID, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });

      expect(configGet).toHaveBeenCalledWith('BCRYPT_COST', 12);
      const [filter, update] = model.findOneAndUpdate.mock.calls[0];
      expect(filter).toMatchObject({
        _id: ID,
        deleted: { $ne: true },
        status: 'ACTIVE',
        passwordHash: expect.any(String),
        tokenVersion: 2,
      });
      await expect(
        bcrypt.compare(NEW_PASSWORD, update.$set.passwordHash as string),
      ).resolves.toBe(true);
      expect(update.$unset).toEqual({
        refreshTokenHash: 1,
        refreshTokenExpiresAt: 1,
        rotatedRefreshTokenHashes: 1,
        passwordResetTokenHash: 1,
        passwordResetExpiresAt: 1,
      });
      expect(update.$inc).toEqual({ tokenVersion: 1, revision: 1 });
      expect(update.$set.projectionPending).toBeUndefined();
    });

    it('rejeita reutilizar a senha atual com erro de campo', async () => {
      await expect(
        service.changePassword(ID, {
          currentPassword: PASSWORD,
          newPassword: PASSWORD,
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        response: {
          errors: [expect.objectContaining({ field: 'newPassword' })],
        },
      });
    });

    it('rejeita nova senha fora da política com erro de campo', async () => {
      await expect(
        service.changePassword(ID, {
          currentPassword: PASSWORD,
          newPassword: 'semdigito',
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        response: {
          errors: [expect.objectContaining({ field: 'newPassword' })],
        },
      });
    });
  });

  describe('deleteAccount', () => {
    it('rejeita senha ausente ou errada com 401 genérico', async () => {
      await expect(service.deleteAccount(ID, {})).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        response: {
          message: 'Credenciais inválidas.',
          code: 'invalid_password',
        },
      });

      await expect(
        service.deleteAccount(ID, { password: 'Errada123' }),
      ).rejects.toMatchObject({
        response: { code: 'invalid_password' },
      });
      expect(model.updateOne).not.toHaveBeenCalled();
    });

    it('anonymiza, limpa credenciais e incrementa versão e revisão', async () => {
      await expect(
        service.deleteAccount(ID, { password: PASSWORD }),
      ).resolves.toBeUndefined();

      const [, update] = model.updateOne.mock.calls[0];
      expect(model.updateOne.mock.calls[0][0]).toEqual({
        _id: ID,
        deleted: { $ne: true },
        status: 'ACTIVE',
      });
      expect(update.$set).toMatchObject({
        deleted: true,
        email: `deleted:${ID}`,
        name: 'Deleted user',
        bio: '',
        company: '',
        timezone: '',
        preferences: {},
        projectionPending: true,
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

    it('é idempotente ao excluir novamente a mesma conta', async () => {
      model.findOne.mockReturnValueOnce(queryOf({ ...doc, deleted: true }));

      await expect(
        service.deleteAccount(ID, { password: PASSWORD }),
      ).resolves.toBeUndefined();
      expect(model.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('preferências', () => {
    it('devolve os defaults quando o documento não tem preferências', async () => {
      delete doc.preferences;

      await expect(service.getPreferences(ID)).resolves.toEqual({
        language: 'pt-BR',
        theme: 'system',
        emailNotifications: true,
        processingNotifications: true,
        productUpdates: false,
      });
    });

    it('atualiza somente as preferências informadas', async () => {
      const preferences = await service.updatePreferences(ID, {
        language: 'en',
        theme: 'dark',
        productUpdates: true,
      });

      const [, update] = model.findOneAndUpdate.mock.calls[0];
      expect(update).toEqual({
        $set: {
          'preferences.language': 'en',
          'preferences.theme': 'dark',
          'preferences.productUpdates': true,
        },
      });
      expect(update.$set['preferences.emailNotifications']).toBeUndefined();
      expect(update.$inc).toBeUndefined();
      expect(preferences).toMatchObject({
        language: 'en',
        theme: 'dark',
        emailNotifications: true,
        productUpdates: true,
      });
    });
  });
});
