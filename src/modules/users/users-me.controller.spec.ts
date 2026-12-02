import { HTTP_CODE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Test, TestingModule } from '@nestjs/testing';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { AUDIT_ACTION_KEY } from '../audit/audit-actions';
import { ChangePasswordDto } from './dto/change-password.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { PreferencesDto } from './dto/preferences.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { Role } from './enums/role.enum';
import { UsersMeController } from './users-me.controller';
import { UsersService } from './users.service';

describe('UsersMeController', () => {
  const user: AuthUser = {
    id: '60d5ec49f1d2c81128d4e5f60718',
    email: 'ana.silva@exemplo.com',
    roles: [Role.USER],
    tokenVersion: 1,
  };
  const profile = {
    id: user.id,
    name: 'Ana Silva',
    email: user.email,
    role: 'user' as const,
    bio: '',
    company: '',
    timezone: 'America/Sao_Paulo',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const preferences = {
    language: 'pt-BR' as const,
    theme: 'system' as const,
    emailNotifications: true,
    processingNotifications: true,
    productUpdates: false,
  };

  const users = {
    getProfile: jest.fn().mockResolvedValue(profile),
    updateProfile: jest.fn().mockResolvedValue(profile),
    changePassword: jest.fn().mockResolvedValue(undefined),
    deleteAccount: jest.fn().mockResolvedValue(undefined),
    getPreferences: jest.fn().mockResolvedValue(preferences),
    updatePreferences: jest.fn().mockResolvedValue(preferences),
  };

  let controller: UsersMeController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersMeController],
      providers: [{ provide: UsersService, useValue: users }],
    }).compile();
    controller = module.get<UsersMeController>(UsersMeController);
    jest.clearAllMocks();
  });

  it('registra as rotas sob users/me', () => {
    expect(Reflect.getMetadata(PATH_METADATA, UsersMeController)).toBe(
      'users/me',
    );
  });

  it('usa o id do usuário autenticado em GET /users/me', async () => {
    await expect(controller.getProfile(user)).resolves.toBe(profile);
    expect(users.getProfile).toHaveBeenCalledWith(user.id);
  });

  it('usa o id do usuário autenticado em PATCH /users/me', async () => {
    const dto: UpdateProfileDto = { name: 'Ana' };
    await expect(controller.updateProfile(user, dto)).resolves.toBe(profile);
    expect(users.updateProfile).toHaveBeenCalledWith(user.id, dto);
  });

  it('usa o id do usuário autenticado e responde 204 em change-password', async () => {
    const dto: ChangePasswordDto = {
      currentPassword: 'Senha1234',
      newPassword: 'NovaSenha5678',
    };
    await expect(controller.changePassword(user, dto)).resolves.toBeUndefined();
    expect(users.changePassword).toHaveBeenCalledWith(user.id, dto);
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, controller.changePassword),
    ).toBe(204);
  });

  it('audita a troca de senha sem incluir senhas no targetId', () => {
    const options = Reflect.getMetadata(
      AUDIT_ACTION_KEY,
      controller.changePassword,
    );
    expect(options.action).toBe('user.password_changed');
    expect(options.failedAction).toBe('user.password_change_failed');
    expect(options.targetId({ request: { user } })).toBe(user.id);
    expect(options.metadata).toBeUndefined();
  });

  it('usa o id do usuário autenticado e responde 204 em DELETE /users/me', async () => {
    const dto: DeleteAccountDto = { password: 'Senha1234' };
    await expect(controller.deleteAccount(user, dto)).resolves.toBeUndefined();
    expect(users.deleteAccount).toHaveBeenCalledWith(user.id, dto);
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, controller.deleteAccount),
    ).toBe(204);

    const options = Reflect.getMetadata(
      AUDIT_ACTION_KEY,
      controller.deleteAccount,
    );
    expect(options.action).toBe('user.deleted');
    expect(options.failedAction).toBe('user.deletion_failed');
    expect(options.targetId({ request: { user } })).toBe(user.id);
    expect(options.metadata).toBeUndefined();
  });

  it('usa o id do usuário autenticado em GET /users/me/preferences', async () => {
    await expect(controller.getPreferences(user)).resolves.toBe(preferences);
    expect(users.getPreferences).toHaveBeenCalledWith(user.id);
  });

  it('usa o id do usuário autenticado em PATCH /users/me/preferences', async () => {
    const dto: PreferencesDto = { theme: 'dark' };
    await expect(controller.updatePreferences(user, dto)).resolves.toBe(
      preferences,
    );
    expect(users.updatePreferences).toHaveBeenCalledWith(user.id, dto);
  });
});
