import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { createValidationPipe } from '../../shared/validation/validation-pipe.factory';
import {
  BIO_MAX_LENGTH,
  COMPANY_MAX_LENGTH,
  PASSWORD_MAX_LENGTH,
  TIMEZONE_MAX_LENGTH,
} from '../schemas/user.schema';
import { ChangePasswordDto } from './change-password.dto';
import { PreferencesDto } from './preferences.dto';
import { UpdateProfileDto } from './update-profile.dto';

const fieldsOf = async (value: object): Promise<string[]> =>
  (await validate(value)).map((error) => error.property);

describe('DTOs de configuração da conta', () => {
  describe('PreferencesDto', () => {
    it('aceita valores válidos e omite preferências ausentes', async () => {
      const dto = plainToInstance(
        PreferencesDto,
        {
          language: 'en',
          theme: 'dark',
          emailNotifications: false,
          processingNotifications: true,
          productUpdates: true,
        },
        { enableImplicitConversion: true },
      );

      expect(await validate(dto)).toEqual([]);
      expect(dto.emailNotifications).toBe(false);
    });

    it('rejeita language e theme desconhecidos com o campo no erro', async () => {
      const dto = plainToInstance(
        PreferencesDto,
        { language: 'fr', theme: 'solarized' },
        { enableImplicitConversion: true },
      );

      expect(await fieldsOf(dto)).toEqual(['language', 'theme']);
    });

    it.each([
      ['true', 'emailNotifications'],
      ['false', 'processingNotifications'],
      [1, 'productUpdates'],
      [null, 'emailNotifications'],
    ])('rejeita o valor não booleano %p em %s', async (value, field) => {
      const dto = plainToInstance(
        PreferencesDto,
        { [field]: value },
        { enableImplicitConversion: true },
      );

      expect(await fieldsOf(dto)).toEqual([field]);
      expect((dto as unknown as Record<string, unknown>)[field]).toBe(value);
    });

    it.each(['language', 'theme'])(
      'rejeita %s nulo com 400 e o campo no erro',
      async (field) => {
        const pipe = createValidationPipe();

        await expect(
          pipe.transform(
            { [field]: null },
            { type: 'body', metatype: PreferencesDto, data: '' },
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: {
            message: expect.arrayContaining([
              expect.objectContaining({ field }),
            ]),
          },
        });
      },
    );
  });

  describe('ChangePasswordDto', () => {
    it('aceita senha com letra, dígito e 8 caracteres', async () => {
      const dto = plainToInstance(ChangePasswordDto, {
        currentPassword: 'Senha1234',
        newPassword: 'NovaSenha5678',
      });

      expect(await validate(dto)).toEqual([]);
    });

    it.each([
      ['curta', 'Ab1'],
      ['sem dígito', 'SemDigito'],
      ['sem letra', '12345678'],
    ])('rejeita nova senha %s', async (_label, newPassword) => {
      const dto = plainToInstance(ChangePasswordDto, {
        currentPassword: 'Senha1234',
        newPassword,
      });

      expect(await fieldsOf(dto)).toEqual(['newPassword']);
    });

    it('exige currentPassword', async () => {
      const dto = plainToInstance(ChangePasswordDto, {
        newPassword: 'NovaSenha5678',
      });

      expect(await fieldsOf(dto)).toEqual(['currentPassword']);
    });

    it.each(['currentPassword', 'newPassword'])(
      'rejeita %s acima do limite com o campo no erro',
      async (field) => {
        const dto = plainToInstance(ChangePasswordDto, {
          currentPassword: 'Senha1234',
          newPassword: 'NovaSenha5678',
          [field]: 'a'.repeat(PASSWORD_MAX_LENGTH + 1),
        });

        expect(await fieldsOf(dto)).toEqual([field]);
      },
    );
  });

  describe('UpdateProfileDto', () => {
    it('normaliza e-mail e ignora campos ausentes', async () => {
      const pipe = createValidationPipe();
      const dto = await pipe.transform(
        { email: '  ANA@EXEMPLO.COM ', bio: 'Bio' },
        { type: 'body', metatype: UpdateProfileDto, data: '' },
      );

      expect(dto).toMatchObject({
        email: 'ana@exemplo.com',
        bio: 'Bio',
      });
      expect(dto.name).toBeUndefined();
    });

    it.each(['name', 'email', 'bio', 'company', 'timezone'])(
      'rejeita %s nulo com 400 e o campo no erro',
      async (field) => {
        const pipe = createValidationPipe();

        await expect(
          pipe.transform(
            { [field]: null },
            { type: 'body', metatype: UpdateProfileDto, data: '' },
          ),
        ).rejects.toMatchObject({
          status: 400,
          response: {
            message: expect.arrayContaining([
              expect.objectContaining({ field }),
            ]),
          },
        });
      },
    );

    it.each([
      ['bio', BIO_MAX_LENGTH + 1],
      ['company', COMPANY_MAX_LENGTH + 1],
      ['timezone', TIMEZONE_MAX_LENGTH + 1],
    ])('rejeita %s acima do limite', async (field, length) => {
      const dto = plainToInstance(UpdateProfileDto, {
        [field]: 'a'.repeat(length),
      });

      expect(await fieldsOf(dto)).toEqual([field]);
    });

    it.each(['roles', 'status', 'password', 'tokenVersion'])(
      'rejeita o campo privilegiado %s',
      async (field) => {
        const pipe = createValidationPipe();

        await expect(
          pipe.transform(
            { [field]: field === 'roles' ? ['ADMIN'] : 'alterado' },
            { type: 'body', metatype: UpdateProfileDto, data: '' },
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
      },
    );
  });
});
