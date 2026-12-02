import {
  ConflictException,
  HttpException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash } from 'crypto';
import { InMemoryEventPublisher } from '../events/in-memory-event-publisher';
import { UsersService } from '../users/users.service';
import {
  AuthService,
  EMAIL_TAKEN,
  INVALID_CREDENTIALS,
  INVALID_REFRESH_TOKEN,
} from './auth.service';
import { LoginRateLimiterService } from './rate-limit/login-rate-limiter.service';
import {
  RefreshRateLimitedException,
  RefreshRateLimiterService,
} from './rate-limit/refresh-rate-limiter.service';

const PASSWORD = 'Senha1234';
const SECRET = 'test-secret-key-min-32-characters-long';
const IP = '203.0.113.7';

describe('AuthService', () => {
  let users: {
    existsByEmail: jest.Mock;
    createWithHash: jest.Mock;
    findAuthByEmail: jest.Mock;
    saveRefreshToken: jest.Mock;
    clearRefreshToken: jest.Mock;
    findRefreshTokenOwner: jest.Mock;
    rotateRefreshToken: jest.Mock;
    revokeRefreshTokenChain: jest.Mock;
  };
  let limiter: {
    assertAllowed: jest.Mock;
    recordFailure: jest.Mock;
    reset: jest.Mock;
  };
  let refreshLimiter: { consume: jest.Mock };
  let jwt: JwtService;
  let service: AuthService;

  const buildService = (overrides: Record<string, unknown> = {}) => {
    // BCRYPT_COST=4 nos testes (o padrão de produção é 12).
    const config = {
      get: (key: string, fallback: unknown) =>
        key in overrides
          ? overrides[key]
          : key === 'BCRYPT_COST'
            ? 4
            : fallback,
    } as unknown as ConfigService;
    return new AuthService(
      users as unknown as UsersService,
      jwt,
      limiter as unknown as LoginRateLimiterService,
      refreshLimiter as unknown as RefreshRateLimiterService,
      config,
    );
  };

  beforeEach(() => {
    users = {
      existsByEmail: jest.fn().mockResolvedValue(false),
      createWithHash: jest.fn(),
      findAuthByEmail: jest.fn(),
      saveRefreshToken: jest.fn().mockResolvedValue(undefined),
      clearRefreshToken: jest.fn().mockResolvedValue(undefined),
      findRefreshTokenOwner: jest.fn().mockResolvedValue({ id: 'u1' }),
      rotateRefreshToken: jest.fn().mockResolvedValue({
        id: 'u1',
        email: 'ana@exemplo.com',
        roles: ['USER'],
      }),
      revokeRefreshTokenChain: jest.fn().mockResolvedValue(null),
    };
    refreshLimiter = {
      consume: jest
        .fn()
        .mockResolvedValue({ allowed: true, retryAfterSeconds: 60 }),
    };
    limiter = {
      assertAllowed: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
      reset: jest.fn().mockResolvedValue(undefined),
    };
    jwt = new JwtService({
      secret: SECRET,
      signOptions: { algorithm: 'HS256', expiresIn: '15m' },
    });
    service = buildService();
  });

  afterEach(() => jest.restoreAllMocks());

  describe('register', () => {
    const dto = {
      name: 'Ana Silva',
      email: ' Ana@Exemplo.com ',
      password: PASSWORD,
    };

    beforeEach(() => {
      users.createWithHash.mockImplementation((data: { roles: string[] }) =>
        Promise.resolve({
          id: 'u1',
          name: 'Ana Silva',
          email: 'ana@exemplo.com',
          roles: data.roles,
        }),
      );
    });

    it('cria o usuário com e-mail normalizado, papel USER e retorna { id, name, email, roles }', async () => {
      const result = await service.register(dto);

      expect(users.existsByEmail).toHaveBeenCalledWith('ana@exemplo.com');
      expect(users.createWithHash).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Ana Silva',
          email: 'ana@exemplo.com',
          roles: ['USER'],
        }),
      );
      expect(result).toEqual({
        id: 'u1',
        name: 'Ana Silva',
        email: 'ana@exemplo.com',
        roles: ['USER'],
      });
    });

    it('armazena um hash bcrypt válido, diferente da senha enviada', async () => {
      await service.register(dto);

      const { passwordHash } = users.createWithHash.mock.calls[0][0];
      expect(passwordHash).not.toBe(PASSWORD);
      expect(passwordHash).toMatch(/^\$2[aby]\$04\$/);
      expect(await bcrypt.compare(PASSWORD, passwordHash)).toBe(true);
      expect(await bcrypt.compare('outra-senha1', passwordHash)).toBe(false);
    });

    it('usa o custo padrão 12 quando BCRYPT_COST não é configurado', async () => {
      const defaultCost = new AuthService(
        users as unknown as UsersService,
        jwt,
        limiter as unknown as LoginRateLimiterService,
        refreshLimiter as unknown as RefreshRateLimiterService,
        { get: (_key: string, fallback: unknown) => fallback } as ConfigService,
      );

      await defaultCost.register(dto);

      const { passwordHash } = users.createWithHash.mock.calls[0][0];
      expect(bcrypt.getRounds(passwordHash)).toBe(12);
    });

    it('a resposta nunca contém senha nem hash', async () => {
      const result = await service.register(dto);

      expect(JSON.stringify(result)).not.toMatch(/passwordHash|\$2[aby]\$/);
      expect(JSON.stringify(result)).not.toContain(PASSWORD);
    });

    it('lança 409 quando o e-mail já existe, sem criar o usuário', async () => {
      users.existsByEmail.mockResolvedValue(true);

      const error = await service.register(dto).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).message).toBe(EMAIL_TAKEN);
      expect(users.createWithHash).not.toHaveBeenCalled();
    });

    it('não loga o payload (senha)', async () => {
      const spies = (['log', 'warn', 'error', 'debug'] as const).map((m) =>
        jest.spyOn(Logger.prototype, m),
      );

      await service.register(dto);

      expect(JSON.stringify(spies.map((s) => s.mock.calls))).not.toContain(
        PASSWORD,
      );
    });
  });

  describe('login', () => {
    let passwordHash: string;
    const user = () => ({
      id: 'u1',
      name: 'Ana Silva',
      email: 'ana@exemplo.com',
      roles: ['USER', 'ADMIN'],
      passwordHash,
    });
    const valid = { email: 'ana@exemplo.com', password: PASSWORD };

    beforeAll(async () => {
      passwordHash = await bcrypt.hash(PASSWORD, 4);
    });

    beforeEach(() => users.findAuthByEmail.mockResolvedValue(user()));

    it('com credenciais válidas retorna { accessToken, refreshToken, user } com perfil sanitizado', async () => {
      const result = await service.login(
        { email: ' Ana@Exemplo.com ', password: PASSWORD },
        IP,
      );

      expect(users.findAuthByEmail).toHaveBeenCalledWith('ana@exemplo.com');
      expect(Object.keys(result).sort()).toEqual([
        'accessToken',
        'refreshToken',
        'user',
      ]);
      expect(result.user).toEqual({
        id: 'u1',
        name: 'Ana Silva',
        email: 'ana@exemplo.com',
        roles: ['USER', 'ADMIN'],
      });
      expect(JSON.stringify(result)).not.toContain(passwordHash);
      expect(JSON.stringify(result)).not.toContain(PASSWORD);
    });

    it('assina o access token HS256 com sub, email e roles, expirando em 15 minutos', async () => {
      const { accessToken } = await service.login(valid, IP);

      const header = JSON.parse(
        Buffer.from(accessToken.split('.')[0], 'base64url').toString(),
      );
      const claims = jwt.verify<Record<string, unknown>>(accessToken);
      expect(header.alg).toBe('HS256');
      expect(claims).toEqual(
        expect.objectContaining({
          sub: 'u1',
          email: 'ana@exemplo.com',
          roles: ['USER', 'ADMIN'],
        }),
      );
      expect((claims.exp as number) - (claims.iat as number)).toBe(15 * 60);
    });

    it('emite um refresh token opaco e persiste só o SHA-256, com validade de 7 dias', async () => {
      const before = Date.now();
      const { refreshToken } = await service.login(valid, IP);
      const after = Date.now();

      expect(refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes, base64url
      const [id, savedHash, expiresAt] = users.saveRefreshToken.mock.calls[0];
      expect(id).toBe('u1');
      expect(savedHash).toBe(
        createHash('sha256').update(refreshToken).digest('hex'),
      );
      expect(savedHash).not.toBe(refreshToken);
      const week = 7 * 24 * 60 * 60 * 1000;
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + week);
      expect(expiresAt.getTime()).toBeLessThanOrEqual(after + week);
    });

    it('gera um refresh token diferente a cada login', async () => {
      const a = await service.login(valid, IP);
      const b = await service.login(valid, IP);

      expect(a.refreshToken).not.toBe(b.refreshToken);
    });

    it('e-mail desconhecido: 401 genérico', async () => {
      users.findAuthByEmail.mockResolvedValue(null);

      const error = await service
        .login({ email: 'ninguem@exemplo.com', password: PASSWORD }, IP)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).message).toBe(
        INVALID_CREDENTIALS,
      );
      expect(users.saveRefreshToken).not.toHaveBeenCalled();
    });

    it('senha errada: 401 idêntico ao do e-mail desconhecido', async () => {
      users.findAuthByEmail.mockResolvedValueOnce(null);
      const unknown = await service
        .login({ email: 'ninguem@exemplo.com', password: PASSWORD }, IP)
        .catch((e: unknown) => e);

      const wrong = await service
        .login({ email: 'ana@exemplo.com', password: 'Errada1234' }, IP)
        .catch((e: unknown) => e);

      expect(wrong).toBeInstanceOf(UnauthorizedException);
      expect((wrong as UnauthorizedException).getResponse()).toEqual(
        (unknown as UnauthorizedException).getResponse(),
      );
      expect(users.saveRefreshToken).not.toHaveBeenCalled();
    });

    it('não loga senha, hash nem tokens', async () => {
      const spies = (['log', 'warn', 'error', 'debug'] as const).map((m) =>
        jest.spyOn(Logger.prototype, m),
      );

      const { accessToken, refreshToken } = await service.login(valid, IP);

      const logged = JSON.stringify(spies.map((s) => s.mock.calls));
      expect(logged).not.toContain(PASSWORD);
      expect(logged).not.toContain(passwordHash);
      expect(logged).not.toContain(accessToken);
      expect(logged).not.toContain(refreshToken);
    });

    describe('rate limiter', () => {
      it('consulta o limite com e-mail normalizado e IP antes de verificar credenciais', async () => {
        await service.login(
          { email: ' ANA@exemplo.com ', password: PASSWORD },
          IP,
        );

        expect(limiter.assertAllowed).toHaveBeenCalledWith(
          'ana@exemplo.com',
          IP,
        );
        expect(limiter.assertAllowed.mock.invocationCallOrder[0]).toBeLessThan(
          users.findAuthByEmail.mock.invocationCallOrder[0],
        );
      });

      it('responde 429 e nem consulta o usuário quando o limite foi atingido', async () => {
        limiter.assertAllowed.mockRejectedValue(
          new HttpException('bloqueado', 429),
        );

        const error = await service.login(valid, IP).catch((e: unknown) => e);

        expect((error as HttpException).getStatus()).toBe(429);
        expect(users.findAuthByEmail).not.toHaveBeenCalled();
        expect(limiter.recordFailure).not.toHaveBeenCalled();
      });

      it('conta a falha (senha errada e e-mail desconhecido) e não zera o contador', async () => {
        await service
          .login({ email: 'ana@exemplo.com', password: 'Errada1234' }, IP)
          .catch(() => undefined);
        users.findAuthByEmail.mockResolvedValueOnce(null);
        await service
          .login({ email: 'ninguem@exemplo.com', password: PASSWORD }, IP)
          .catch(() => undefined);

        expect(limiter.recordFailure).toHaveBeenNthCalledWith(
          1,
          'ana@exemplo.com',
          IP,
        );
        expect(limiter.recordFailure).toHaveBeenNthCalledWith(
          2,
          'ninguem@exemplo.com',
          IP,
        );
        expect(limiter.reset).not.toHaveBeenCalled();
      });

      it('no sucesso zera o contador do e-mail e não conta falha', async () => {
        await service.login(valid, IP);

        expect(limiter.reset).toHaveBeenCalledWith('ana@exemplo.com');
        expect(limiter.recordFailure).not.toHaveBeenCalled();
      });
    });
  });

  describe('refresh (US-018)', () => {
    const OLD = 'token-antigo-'.padEnd(43, 'x');
    const oldHash = createHash('sha256').update(OLD).digest('hex');
    let events: InMemoryEventPublisher;
    let svc: AuthService;

    beforeEach(() => {
      events = new InMemoryEventPublisher();
      svc = new AuthService(
        users as unknown as UsersService,
        jwt,
        limiter as unknown as LoginRateLimiterService,
        refreshLimiter as unknown as RefreshRateLimiterService,
        {
          get: (_key: string, fallback: unknown) => fallback,
        } as unknown as ConfigService,
        events,
      );
    });

    it('retorna um novo par e rotaciona: troca o hash do token enviado pelo SHA-256 do novo (+7 dias)', async () => {
      const before = Date.now();

      const result = await svc.refresh({ refreshToken: OLD });

      expect(Object.keys(result).sort()).toEqual([
        'accessToken',
        'refreshToken',
      ]);
      expect(result.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(result.refreshToken).not.toBe(OLD);
      const [current, next, expiresAt] = users.rotateRefreshToken.mock.calls[0];
      expect(current).toBe(oldHash);
      expect(next).toBe(
        createHash('sha256').update(result.refreshToken).digest('hex'),
      );
      expect((expiresAt as Date).getTime()).toBeGreaterThanOrEqual(
        before + 7 * 24 * 60 * 60 * 1000,
      );
      expect(users.revokeRefreshTokenChain).not.toHaveBeenCalled();
    });

    it('o access token carrega os papéis ATUAIS devolvidos pela rotação', async () => {
      users.rotateRefreshToken.mockResolvedValueOnce({
        id: 'u1',
        email: 'ana@exemplo.com',
        roles: ['USER', 'ADMIN'],
      });

      const { accessToken } = await svc.refresh({ refreshToken: OLD });

      const claims = jwt.verify<Record<string, unknown>>(accessToken);
      expect(claims).toMatchObject({
        sub: 'u1',
        email: 'ana@exemplo.com',
        roles: ['USER', 'ADMIN'],
      });
    });

    it('token desconhecido: 401 genérico sem consumir rate limit nem rotacionar', async () => {
      users.findRefreshTokenOwner.mockResolvedValueOnce(null);

      const error = await svc
        .refresh({ refreshToken: OLD })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as Error).message).toBe(INVALID_REFRESH_TOKEN);
      expect(refreshLimiter.consume).not.toHaveBeenCalled();
      expect(users.rotateRefreshToken).not.toHaveBeenCalled();
    });

    it('aplica o rate limit POR USUÁRIO antes de rotacionar', async () => {
      await svc.refresh({ refreshToken: OLD });

      expect(refreshLimiter.consume).toHaveBeenCalledWith('u1');
      expect(refreshLimiter.consume.mock.invocationCallOrder[0]).toBeLessThan(
        users.rotateRefreshToken.mock.invocationCallOrder[0],
      );
    });

    it('acima do limite: 429 com retryAfterSeconds e a cadeia não é tocada', async () => {
      refreshLimiter.consume.mockResolvedValueOnce({
        allowed: false,
        retryAfterSeconds: 42,
      });

      const error = await svc
        .refresh({ refreshToken: OLD })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(RefreshRateLimitedException);
      expect((error as RefreshRateLimitedException).getStatus()).toBe(429);
      expect((error as RefreshRateLimitedException).retryAfterSeconds).toBe(42);
      expect(users.rotateRefreshToken).not.toHaveBeenCalled();
      expect(users.revokeRefreshTokenChain).not.toHaveBeenCalled();
    });

    it('reuso de token rotacionado: revoga a cadeia, audita e responde 401', async () => {
      users.rotateRefreshToken.mockResolvedValueOnce(null);
      users.revokeRefreshTokenChain.mockResolvedValueOnce('u1');
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      const error = await svc
        .refresh({ refreshToken: OLD })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as Error).message).toBe(INVALID_REFRESH_TOKEN);
      expect(users.revokeRefreshTokenChain).toHaveBeenCalledWith(oldHash);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Reuso de refresh token detectado'),
      );
      expect(events.published).toEqual([
        {
          topic: 'users',
          payload: {
            type: 'user.refresh_token_reused',
            userId: 'u1',
            occurredAt: expect.any(String),
          },
        },
      ]);
    });

    it('token atual expirado (não é reuso): 401 sem evento', async () => {
      users.rotateRefreshToken.mockResolvedValueOnce(null);
      users.revokeRefreshTokenChain.mockResolvedValueOnce(null);

      await expect(svc.refresh({ refreshToken: OLD })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(events.published).toHaveLength(0);
    });

    it('não loga nenhum token', async () => {
      const spies = (['log', 'warn', 'error', 'debug'] as const).map((m) =>
        jest.spyOn(Logger.prototype, m).mockImplementation(),
      );
      const { accessToken, refreshToken } = await svc.refresh({
        refreshToken: OLD,
      });
      users.rotateRefreshToken.mockResolvedValueOnce(null);
      users.revokeRefreshTokenChain.mockResolvedValueOnce('u1');
      await svc.refresh({ refreshToken: OLD }).catch(() => undefined);

      const logged = JSON.stringify(spies.map((s) => s.mock.calls));
      for (const secret of [OLD, oldHash, accessToken, refreshToken]) {
        expect(logged).not.toContain(secret);
      }
    });
  });

  describe('logout', () => {
    let events: InMemoryEventPublisher;
    let withEvents: AuthService;

    beforeEach(() => {
      events = new InMemoryEventPublisher();
      const config = {
        get: (_key: string, fallback: unknown) => fallback,
      } as unknown as ConfigService;
      withEvents = new AuthService(
        users as unknown as UsersService,
        jwt,
        limiter as unknown as LoginRateLimiterService,
        refreshLimiter as unknown as RefreshRateLimiterService,
        config,
        events,
      );
    });

    it('remove o refresh token do usuário', async () => {
      await withEvents.logout('u1');

      expect(users.clearRefreshToken).toHaveBeenCalledWith('u1');
    });

    it('audita o evento user.logged_out com userId e timestamp ISO', async () => {
      const before = Date.now();

      await withEvents.logout('u1');

      expect(events.published).toHaveLength(1);
      const { topic, payload } = events.published[0];
      expect(topic).toBe('users');
      expect(payload).toEqual({
        type: 'user.logged_out',
        userId: 'u1',
        occurredAt: expect.any(String),
      });
      const at = Date.parse(payload.occurredAt as string);
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(Date.now());
    });

    it('é idempotente: repetir o logout não lança erro', async () => {
      await withEvents.logout('u1');
      await expect(withEvents.logout('u1')).resolves.toBeUndefined();
      expect(users.clearRefreshToken).toHaveBeenCalledTimes(2);
    });

    it('falha ao publicar o evento não derruba o logout (vira warn)', async () => {
      jest.spyOn(events, 'publish').mockRejectedValue(new Error('broker off'));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      await expect(withEvents.logout('u1')).resolves.toBeUndefined();
      expect(users.clearRefreshToken).toHaveBeenCalledWith('u1');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Falha ao publicar user.logged_out'),
      );
    });
  });

  describe('configuração', () => {
    it('falha com mensagem clara quando JWT_REFRESH_EXPIRES_IN é inválido', () => {
      expect(() =>
        buildService({ JWT_REFRESH_EXPIRES_IN: 'uma semana' }),
      ).toThrow('Duração inválida');
    });

    it.each([
      ['30s', 30_000],
      ['15m', 900_000],
      ['12h', 43_200_000],
      ['7d', 604_800_000],
    ])('aceita JWT_REFRESH_EXPIRES_IN=%s', async (value, ms) => {
      const custom = buildService({ JWT_REFRESH_EXPIRES_IN: value });
      users.findAuthByEmail.mockResolvedValue({
        id: 'u1',
        name: 'Ana',
        email: 'ana@exemplo.com',
        roles: ['USER'],
        passwordHash: await bcrypt.hash(PASSWORD, 4),
      });

      const before = Date.now();
      await custom.login({ email: 'ana@exemplo.com', password: PASSWORD }, IP);

      const expiresAt = users.saveRefreshToken.mock.calls[0][2] as Date;
      expect(expiresAt.getTime() - before).toBeGreaterThanOrEqual(ms);
      expect(expiresAt.getTime() - before).toBeLessThan(ms + 5000);
    });
  });
});
