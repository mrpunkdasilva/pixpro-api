// BCRYPT_COST precisa ser definido ANTES de importar o app (o ConfigModule lê
// o ambiente na importação). Nos testes o custo é 4; em produção, 12.
process.env.BCRYPT_COST = '4';

import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createHash } from 'crypto';
import type Redis from 'ioredis';
import { Model } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { configureApp } from '../../app.setup';
import { User, UserDocument } from '../users/schemas/user.schema';
import { REDIS_CLIENT } from './rate-limit/redis.module';
import { JwtStrategy } from './strategies/jwt.strategy';
import { UsersService } from '../users/users.service';
import { Role } from '../users/enums/role.enum';
// US-015 A2: integração do login com o app completo, MongoDB e Redis REAIS
// (sem mocks). Os e-mails deste arquivo usam o domínio @login.test, e só eles
// (e as chaves login:fail:*) são apagados.
const EMAIL_FILTER = { email: /@login\.test$/ };
const EMAIL = 'ana@login.test';
const PASSWORD = 'Senha1234';
const WRONG = 'Errada1234';
const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

describe('POST /api/auth/login (integração, MongoDB e Redis reais)', () => {
  let app: NestExpressApplication;
  let userModel: Model<UserDocument>;
  let redis: Redis;

  const login = (body: object) =>
    request(app.getHttpServer()).post('/api/auth/login').send(body);
  const register = (email: string) =>
    request(app.getHttpServer())
      .post('/api/auth/register')
      .send({ name: 'Ana Silva', email, password: PASSWORD });
  const storedUser = (email = EMAIL) =>
    userModel.findOne({ email }).select('+passwordHash +refreshTokenHash');
  const clearLimiterKeys = async () => {
    // Também o contador de cadastro por IP (5/hora): este arquivo registra um
    // usuário a cada teste, todos do mesmo IP local.
    const keys = [
      ...(await redis.keys('login:fail:*')),
      ...(await redis.keys('rl:register:ip:*127.0.0.1')),
    ];
    if (keys.length) await redis.del(...keys);
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();

    userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
    redis = app.get<Redis>(REDIS_CLIENT, { strict: false });
    await userModel.init();
  });

  beforeEach(async () => {
    await userModel.deleteMany(EMAIL_FILTER);
    await clearLimiterKeys();
    // O usuário é criado pelo próprio endpoint de registro (hash bcrypt real).
    expect((await register(EMAIL)).status).toBe(201);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await userModel.deleteMany(EMAIL_FILTER);
    await clearLimiterKeys();
    await app.close();
  });

  it('responde 200 com { accessToken, refreshToken, user } e perfil sem senha nem hash', async () => {
    const res = await login({ email: EMAIL, password: PASSWORD });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'accessToken',
      'refreshToken',
      'user',
    ]);
    expect(res.body.user).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{24}$/),
      name: 'Ana Silva',
      email: EMAIL,
      roles: ['USER'],
    });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toMatch(/passwordHash|refreshTokenHash|\$2[aby]\$/);
  });

  it('o e-mail do login não diferencia maiúsculas nem espaços nas pontas', async () => {
    const res = await login({ email: '  ANA@Login.TEST ', password: PASSWORD });

    expect(res.status).toBe(200);
  });

  it('assina o access token HS256 com sub, email e roles, válido por 15 minutos', async () => {
    const res = await login({ email: EMAIL, password: PASSWORD });

    const jwt = app.get(JwtService);
    const header = JSON.parse(
      Buffer.from(res.body.accessToken.split('.')[0], 'base64url').toString(),
    );
    const claims = jwt.verify<Record<string, unknown>>(res.body.accessToken);
    expect(header.alg).toBe('HS256');
    expect(claims.sub).toBe(res.body.user.id);
    expect(claims.email).toBe(EMAIL);
    expect(claims.roles).toEqual(['USER']);
    expect((claims.exp as number) - (claims.iat as number)).toBe(15 * 60);
  });

  it('o refreshTokenHash salvo no usuário é o SHA-256 do token retornado (nunca o token)', async () => {
    const res = await login({ email: EMAIL, password: PASSWORD });

    const stored = await storedUser();
    expect(res.body.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(stored?.refreshTokenHash).toBeDefined();
    expect(stored?.refreshTokenHash).not.toBe(res.body.refreshToken);
    expect(stored?.refreshTokenHash).toBe(sha256(res.body.refreshToken));
    expect(JSON.stringify(stored?.toObject())).not.toContain(
      res.body.refreshToken,
    );
  });

  it('o refresh token não é devolvido de novo: só existe na resposta do login', async () => {
    const res = await login({ email: EMAIL, password: PASSWORD });
    const again = await login({ email: EMAIL, password: PASSWORD });

    // O segundo login emite outro token e a resposta do primeiro não é repetida.
    expect(again.body.refreshToken).not.toBe(res.body.refreshToken);
    expect(JSON.stringify(again.body)).not.toContain(res.body.refreshToken);
    expect((await storedUser())?.refreshTokenHash).toBe(
      sha256(again.body.refreshToken),
    );
  });

  it('o refresh token expira em 7 dias', async () => {
    const before = Date.now();
    await login({ email: EMAIL, password: PASSWORD });

    const stored = await storedUser();
    const week = 7 * 24 * 60 * 60 * 1000;
    const expiresAt = (stored?.refreshTokenExpiresAt as Date).getTime();
    expect(expiresAt).toBeGreaterThanOrEqual(before + week);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + week);
  });

  it('e-mail desconhecido e senha errada: o mesmo 401 genérico', async () => {
    const unknown = await login({
      email: 'ninguem@login.test',
      password: PASSWORD,
    });
    const wrong = await login({ email: EMAIL, password: WRONG });

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    for (const field of ['statusCode', 'message', 'errors'] as const) {
      expect(unknown.body[field]).toEqual(wrong.body[field]);
    }
    expect(wrong.body.message).toBe('Credenciais inválidas.');
    expect(JSON.stringify(wrong.body)).not.toMatch(/senha|password|e-mail/i);
    expect((await storedUser())?.refreshTokenHash).toBeUndefined();
  });

  it('responde 400 com erro no campo para e-mail inválido ou senha ausente', async () => {
    const badEmail = await login({ email: 'formato-invalido', password: 'x' });
    const noPassword = await login({ email: EMAIL });

    expect(badEmail.status).toBe(400);
    expect(badEmail.body.errors).toEqual([
      { field: 'email', reason: 'email deve ser um e-mail válido' },
    ]);
    expect(noPassword.status).toBe(400);
    expect(
      (noPassword.body.errors as { field: string }[]).map((e) => e.field),
    ).toContain('password');
  });

  it('não loga senha, hash nem tokens', async () => {
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((m) =>
      jest.spyOn(Logger.prototype, m),
    );

    const res = await login({ email: EMAIL, password: PASSWORD });

    const stored = await storedUser();
    const logged = JSON.stringify(spies.map((s) => s.mock.calls));
    expect(logged).not.toContain(PASSWORD);
    expect(logged).not.toContain(stored?.passwordHash as string);
    expect(logged).not.toContain(res.body.accessToken);
    expect(logged).not.toContain(res.body.refreshToken);
  });

  describe('rate limiter do login (Redis real)', () => {
    it('bloqueia com 429 depois de 5 falhas do mesmo e-mail, mesmo com a senha certa', async () => {
      for (let i = 0; i < 5; i++) {
        expect((await login({ email: EMAIL, password: WRONG })).status).toBe(
          401,
        );
      }

      const blocked = await login({ email: EMAIL, password: PASSWORD });

      expect(blocked.status).toBe(429);
      expect(blocked.body.statusCode).toBe(429);
      expect(await redis.get(`login:fail:email:${EMAIL}`)).toBe('5');
      // Bloqueado: nenhum refresh token foi emitido.
      expect((await storedUser())?.refreshTokenHash).toBeUndefined();
    });

    it('a 5ª falha ainda responde 401 (o bloqueio começa na 6ª tentativa)', async () => {
      for (let i = 0; i < 4; i++)
        await login({ email: EMAIL, password: WRONG });

      const fifth = await login({ email: EMAIL, password: WRONG });

      expect(fifth.status).toBe(401);
    });

    it('o bloqueio de um e-mail não afeta outro e-mail', async () => {
      await register('bia@login.test');
      for (let i = 0; i < 5; i++)
        await login({ email: EMAIL, password: WRONG });

      const other = await login({
        email: 'bia@login.test',
        password: PASSWORD,
      });

      expect(other.status).toBe(200);
    });

    it('bloqueia com 429 depois de 20 falhas do mesmo IP, mesmo com e-mails diferentes', async () => {
      for (let i = 0; i < 20; i++) {
        await login({ email: `ninguem${i}@login.test`, password: WRONG });
      }

      const res = await login({ email: EMAIL, password: PASSWORD });

      expect(res.status).toBe(429);
      const ipKeys = await redis.keys('login:fail:ip:*');
      expect(ipKeys).toHaveLength(1);
      expect(await redis.get(ipKeys[0])).toBe('20');
    });

    it('conta só falhas: logins válidos seguidos nunca bloqueiam nem criam contador', async () => {
      for (let i = 0; i < 8; i++) {
        expect((await login({ email: EMAIL, password: PASSWORD })).status).toBe(
          200,
        );
      }

      expect(await redis.keys('login:fail:*')).toEqual([]);
    });

    it('um login válido zera o contador do e-mail', async () => {
      for (let i = 0; i < 4; i++)
        await login({ email: EMAIL, password: WRONG });
      expect(await redis.get(`login:fail:email:${EMAIL}`)).toBe('4');

      expect((await login({ email: EMAIL, password: PASSWORD })).status).toBe(
        200,
      );

      expect(await redis.get(`login:fail:email:${EMAIL}`)).toBeNull();
      // Recomeça do zero: mais 4 falhas ainda não bloqueiam.
      for (let i = 0; i < 4; i++) {
        expect((await login({ email: EMAIL, password: WRONG })).status).toBe(
          401,
        );
      }
    });

    it('usa as chaves login:fail:email:<email> e login:fail:ip:<ip> com janela de 15 minutos', async () => {
      await login({ email: '  ANA@Login.TEST ', password: WRONG });

      const ipKeys = await redis.keys('login:fail:ip:*');
      expect(ipKeys).toHaveLength(1);
      for (const key of [`login:fail:email:${EMAIL}`, ipKeys[0]]) {
        const ttl = await redis.ttl(key);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(15 * 60);
      }
    });

    it('e-mail desconhecido também conta como falha', async () => {
      await login({ email: 'ninguem@login.test', password: PASSWORD });

      expect(await redis.get('login:fail:email:ninguem@login.test')).toBe('1');
    });
  });

  describe('JwtStrategy', () => {
    it('valida o access token emitido e retorna { id, email, roles }', async () => {
      const res = await login({ email: EMAIL, password: PASSWORD });
      const strategy = new JwtStrategy(
        app.get(ConfigService),
        app.get(UsersService),
      );
      const claims = app.get(JwtService).verify<{
        sub: string;
        email: string;
        roles: Role[];
        tokenVersion: number;
      }>(res.body.accessToken);

      await expect(strategy.validate(claims)).resolves.toEqual({
        id: res.body.user.id,
        email: EMAIL,
        roles: [Role.USER],
        tokenVersion: 0,
      });
    });

    it.each([
      ['sub', { email: EMAIL, roles: [Role.USER], tokenVersion: 0 }],
      ['email', { sub: 'u1', roles: [Role.USER], tokenVersion: 0 }],
      ['roles', { sub: 'u1', email: EMAIL, tokenVersion: 0 }],
      ['tokenVersion', { sub: 'u1', email: EMAIL, roles: [Role.USER] }],
    ])('rejeita um token sem %s', async (_name, payload) => {
      const strategy = new JwtStrategy(
        app.get(ConfigService),
        app.get(UsersService),
      );

      await expect(strategy.validate(payload)).rejects.toThrow();
    });
  });
});
