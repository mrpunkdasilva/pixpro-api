import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';
import type { LoginResponseDto } from '../auth/dto/login.dto';

const IP = '127.0.0.75';
const domain = 'users-settings.test';
const password = 'Senha1234';
const newPassword = 'NovaSenha5678';

describe('Configurações da conta (/api/users/me)', () => {
  const profileEmail = `profile-${randomUUID()}@${domain}`;
  const conflictEmail = `conflict-${randomUUID()}@${domain}`;
  const accountEmail = `account-${randomUUID()}@${domain}`;
  let ctx: AuthIntegrationApp;
  let profile: LoginResponseDto;
  let account: LoginResponseDto;
  const ids: string[] = [];

  const http = () => request(ctx.url);
  const bearer = { type: 'bearer' as const };
  const fieldsOf = (body: { errors?: { field: string }[] }) =>
    (body.errors ?? []).map(({ field }) => field);

  const register = async (email: string) => {
    const { body } = await ctx
      .post('/api/auth/register', { name: 'Usuário', email, password })
      .expect(201);
    ids.push(body.id as string);
    return ctx.post('/api/auth/login', { email, password }).expect(200);
  };

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    await ctx.redis.del(`rl:register:ip:${IP}`);
    profile = await (async () => {
      const login = await register(profileEmail);
      return login.body as LoginResponseDto;
    })();
    account = await (async () => {
      const login = await register(accountEmail);
      return login.body as LoginResponseDto;
    })();
    await register(conflictEmail);
  }, 30_000);

  afterAll(async () => {
    if (!ctx) return;
    try {
      await ctx.userModel.deleteMany({ _id: { $in: ids } });
      await ctx.redis.del(`rl:register:ip:${IP}`);
    } finally {
      await ctx.app.close();
    }
  });

  it('devolve o perfil da própria conta com valores padrão', async () => {
    const { body } = await http()
      .get('/api/users/me')
      .auth(profile.accessToken, bearer)
      .expect(200);

    expect(body).toMatchObject({
      id: profile.user.id,
      name: 'Usuário',
      email: profileEmail,
      role: 'user',
      bio: '',
      company: '',
      timezone: 'America/Sao_Paulo',
    });
    expect(body.createdAt).toEqual(expect.any(String));
    expect(body).not.toHaveProperty('passwordHash');
  });

  it('atualiza o perfil e normaliza o e-mail', async () => {
    const { body } = await http()
      .patch('/api/users/me')
      .auth(profile.accessToken, bearer)
      .send({
        name: 'Ana Atualizada',
        email: '  ANA.NOVA@EXEMPLO.COM  ',
        bio: 'Minha bio',
        company: 'PixPro',
        timezone: 'UTC',
      })
      .expect(200);

    expect(body).toMatchObject({
      name: 'Ana Atualizada',
      email: 'ana.nova@exemplo.com',
      bio: 'Minha bio',
      company: 'PixPro',
      timezone: 'UTC',
      role: 'user',
    });
    expect(await ctx.userModel.findById(profile.user.id)).toMatchObject({
      email: 'ana.nova@exemplo.com',
      name: 'Ana Atualizada',
    });
  });

  it('retorna 409 com code email_taken para e-mail duplicado', async () => {
    const { body } = await http()
      .patch('/api/users/me')
      .auth(profile.accessToken, bearer)
      .send({ email: ` ${conflictEmail.toUpperCase()} ` })
      .expect(409);

    expect(body).toMatchObject({
      message: 'E-mail já cadastrado.',
      code: 'email_taken',
    });
  });

  it.each(['roles', 'status', 'password', 'tokenVersion'])(
    'rejeita o campo privilegiado %s',
    async (field) => {
      const { body } = await http()
        .patch('/api/users/me')
        .auth(profile.accessToken, bearer)
        .send({ [field]: field === 'roles' ? ['ADMIN'] : 'alterado' })
        .expect(400);

      expect(fieldsOf(body)).toContain(field);
      expect(await ctx.userModel.findById(profile.user.id)).toMatchObject({
        roles: ['USER'],
        status: 'ACTIVE',
      });
    },
  );

  it('lê e atualiza preferências com valores válidos', async () => {
    const initial = await http()
      .get('/api/users/me/preferences')
      .auth(profile.accessToken, bearer)
      .expect(200);
    expect(initial.body).toEqual({
      language: 'pt-BR',
      theme: 'system',
      emailNotifications: true,
      processingNotifications: true,
      productUpdates: false,
    });

    const { body } = await http()
      .patch('/api/users/me/preferences')
      .auth(profile.accessToken, bearer)
      .send({
        language: 'en',
        theme: 'dark',
        emailNotifications: false,
        processingNotifications: false,
        productUpdates: true,
      })
      .expect(200);
    expect(body).toEqual({
      language: 'en',
      theme: 'dark',
      emailNotifications: false,
      processingNotifications: false,
      productUpdates: true,
    });
    expect(await ctx.userModel.findById(profile.user.id)).toMatchObject({
      preferences: {
        language: 'en',
        theme: 'dark',
        emailNotifications: false,
        processingNotifications: false,
        productUpdates: true,
      },
    });
  });

  it.each([
    [{ language: 'fr' }, 'language'],
    [{ theme: 'solarized' }, 'theme'],
    [{ emailNotifications: 'true' }, 'emailNotifications'],
    [{ processingNotifications: 1 }, 'processingNotifications'],
    [{ productUpdates: 'false' }, 'productUpdates'],
  ])('rejeita preferência inválida %p no campo %s', async (payload, field) => {
    const { body } = await http()
      .patch('/api/users/me/preferences')
      .auth(profile.accessToken, bearer)
      .send(payload)
      .expect(400);

    expect(fieldsOf(body)).toContain(field);
  });

  it.each([
    ['/api/users/me', 'bio'],
    ['/api/users/me', 'email'],
    ['/api/users/me/preferences', 'language'],
    ['/api/users/me/preferences', 'emailNotifications'],
  ])('rejeita %s nulo no campo %s com 400', async (path, field) => {
    const { body } = await http()
      .patch(path)
      .auth(profile.accessToken, bearer)
      .send({ [field]: null })
      .expect(400);

    expect(fieldsOf(body)).toContain(field);
  });

  it('rejeita senha atual errada e reutilização da senha atual', async () => {
    const wrong = await http()
      .post('/api/users/me/change-password')
      .auth(account.accessToken, bearer)
      .send({ currentPassword: 'Errada123', newPassword })
      .expect(401);
    expect(wrong.body).toMatchObject({
      message: 'Credenciais inválidas.',
      code: 'invalid_current_password',
    });

    const same = await http()
      .post('/api/users/me/change-password')
      .auth(account.accessToken, bearer)
      .send({ currentPassword: password, newPassword: password })
      .expect(400);
    expect(fieldsOf(same.body)).toContain('newPassword');
  });

  it('troca a senha, incrementa a versão e invalida access e refresh antigos', async () => {
    const before = await ctx.userModel.findById(account.user.id);
    await http()
      .post('/api/users/me/change-password')
      .auth(account.accessToken, bearer)
      .send({ currentPassword: password, newPassword })
      .expect(204);

    const after = await ctx.userModel
      .findById(account.user.id)
      .select('+passwordHash +refreshTokenHash +rotatedRefreshTokenHashes');
    expect(after?.tokenVersion).toBe((before?.tokenVersion ?? 0) + 1);
    expect(after?.refreshTokenHash).toBeUndefined();
    expect(after?.rotatedRefreshTokenHashes).toBeUndefined();

    await http()
      .get('/api/users/me')
      .auth(account.accessToken, bearer)
      .expect(401);
    await ctx
      .post('/api/auth/refresh', { refreshToken: account.refreshToken })
      .expect(401);
    await ctx
      .post('/api/auth/login', { email: accountEmail, password })
      .expect(401);

    const login = await ctx
      .post('/api/auth/login', { email: accountEmail, password: newPassword })
      .expect(200);
    account = login.body as LoginResponseDto;
  });

  it('exclui a conta após conferir a senha e impede login e refresh', async () => {
    const wrong = await http()
      .delete('/api/users/me')
      .auth(account.accessToken, bearer)
      .send({ password: 'Errada123' })
      .expect(401);
    expect(wrong.body).toMatchObject({
      message: 'Credenciais inválidas.',
      code: 'invalid_password',
    });

    const before = await ctx.userModel.findById(account.user.id);
    await http()
      .delete('/api/users/me')
      .auth(account.accessToken, bearer)
      .send({ password: newPassword })
      .expect(204);

    const after = await ctx.userModel
      .findById(account.user.id)
      .select('+passwordHash +refreshTokenHash');
    expect(after).toMatchObject({
      deleted: true,
      name: 'Deleted user',
      email: `deleted:${account.user.id}`,
      bio: '',
      company: '',
      timezone: '',
    });
    expect(after?.passwordHash).toBeUndefined();
    expect(after?.refreshTokenHash).toBeUndefined();
    expect(after?.tokenVersion).toBe((before?.tokenVersion ?? 0) + 1);

    await ctx
      .post('/api/auth/login', { email: accountEmail, password: newPassword })
      .expect(401);
    await ctx
      .post('/api/auth/refresh', { refreshToken: account.refreshToken })
      .expect(401);
  });
});
