import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';
import { MAX_REFRESHES_PER_USER } from './rate-limit/refresh-rate-limiter.service';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';

// POST /api/auth/refresh com rotação e detecção de reuso (US-018).
// MongoDB e Redis REAIS.
// Este arquivo escuta em 127.0.0.22 (contadores só dele).
const IP = '127.0.0.22';
const EMAIL = 'ana@refresh.test';
const EMAIL_FILTER = { email: /@refresh\.test$/ };
const PASSWORD = 'Senha1234';
const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

describe('POST /api/auth/refresh (integração)', () => {
  let ctx: AuthIntegrationApp;
  let userId: string;

  const refresh = (refreshToken: unknown) =>
    ctx.post('/api/auth/refresh', { refreshToken });
  const login = async (): Promise<Tokens> => {
    const res = await ctx.post('/api/auth/login', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(res.status).toBe(200);
    return res.body;
  };
  const storedUser = () =>
    ctx.userModel
      .findOne({ email: EMAIL })
      .select('+refreshTokenHash +rotatedRefreshTokenHashes');
  const clearRedis = () =>
    ctx.redis.del(
      `rl:register:ip:${IP}`,
      `login:fail:ip:${IP}`,
      ...(userId ? [`rl:refresh:user:${userId}`] : []),
    );

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
  });

  beforeEach(async () => {
    await ctx.userModel.deleteMany(EMAIL_FILTER);
    await clearRedis();
    const res = await ctx.post('/api/auth/register', {
      name: 'Ana Silva',
      email: EMAIL,
      password: PASSWORD,
    });
    expect(res.status).toBe(201);
    userId = res.body.id;
    await ctx.redis.del(`rl:refresh:user:${userId}`);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await ctx.userModel.deleteMany(EMAIL_FILTER);
    await clearRedis();
    await ctx.app.close();
  });

  it('refresh válido retorna novos tokens (access com claims, refresh diferente do anterior)', async () => {
    const first = await login();

    const res = await refresh(first.refreshToken);

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'accessToken',
      'refreshToken',
    ]);
    expect(res.body.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.body.refreshToken).not.toBe(first.refreshToken);
    const claims = ctx.app
      .get(JwtService)
      .verify<Record<string, unknown>>(res.body.accessToken);
    expect(claims.email).toBe(EMAIL);
    expect(claims.roles).toEqual(['USER']);
    expect((claims.exp as number) - (claims.iat as number)).toBe(15 * 60);
  });

  it('substitui refreshTokenHash (só o SHA-256 do novo token) e refreshTokenExpiresAt (+7 dias)', async () => {
    const first = await login();
    const before = Date.now();

    const res = await refresh(first.refreshToken);

    const stored = await storedUser();
    const week = 7 * 24 * 60 * 60 * 1000;
    expect(stored?.refreshTokenHash).toBe(sha256(res.body.refreshToken));
    expect(stored?.refreshTokenHash).not.toBe(sha256(first.refreshToken));
    expect(
      (stored?.refreshTokenExpiresAt as Date).getTime(),
    ).toBeGreaterThanOrEqual(before + week);
    expect(JSON.stringify(stored?.toObject())).not.toContain(
      res.body.refreshToken,
    );
  });

  it('o refresh antigo, usado de novo, retorna 401', async () => {
    const first = await login();
    expect((await refresh(first.refreshToken)).status).toBe(200);

    const reuse = await refresh(first.refreshToken);

    expect(reuse.status).toBe(401);
    expect(reuse.body.message).toBe('Refresh token inválido.');
  });

  it('token inválido retorna 401 genérico', async () => {
    await login();

    const res = await refresh('x'.repeat(43));

    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Refresh token inválido.');
  });

  it('token expirado retorna 401', async () => {
    const first = await login();
    await ctx.userModel.updateOne(
      { email: EMAIL },
      { $set: { refreshTokenExpiresAt: new Date(Date.now() - 1000) } },
    );

    expect((await refresh(first.refreshToken)).status).toBe(401);
  });

  it('não loga o refresh token nem o access token', async () => {
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((m) =>
      jest.spyOn(Logger.prototype, m),
    );
    const first = await login();

    const res = await refresh(first.refreshToken);
    await refresh(first.refreshToken); // 401

    const logged = JSON.stringify(spies.map((s) => s.mock.calls));
    for (const secret of [
      first.refreshToken,
      first.accessToken,
      res.body.refreshToken,
      res.body.accessToken,
    ]) {
      expect(logged).not.toContain(secret);
    }
  });

  describe('US-018: rotação com detecção de reuso', () => {
    it('o token enviado vai para o histórico da cadeia (e só o hash)', async () => {
      const first = await login();

      await refresh(first.refreshToken);

      const stored = await storedUser();
      expect([...(stored?.rotatedRefreshTokenHashes ?? [])]).toEqual([
        sha256(first.refreshToken),
      ]);
    });

    it('reuso de um token rotacionado revoga a cadeia inteira: o token mais novo também passa a dar 401', async () => {
      const first = await login();
      const second = (await refresh(first.refreshToken)).body as Tokens;
      const third = (await refresh(second.refreshToken)).body as Tokens;

      const reuse = await refresh(first.refreshToken);

      expect(reuse.status).toBe(401);
      expect(reuse.body.message).toBe('Refresh token inválido.');
      const stored = await storedUser();
      expect(stored?.refreshTokenHash).toBeUndefined();
      expect(stored?.refreshTokenExpiresAt).toBeUndefined();
      expect(stored?.rotatedRefreshTokenHashes).toBeUndefined();
      expect((await refresh(third.refreshToken)).status).toBe(401);
    });

    it('após a revogação, um novo login inicia uma cadeia nova que funciona', async () => {
      const first = await login();
      await refresh(first.refreshToken);
      await refresh(first.refreshToken); // reuso -> revoga

      const fresh = await login();
      const res = await refresh(fresh.refreshToken);

      expect(res.status).toBe(200);
    });

    it('login zera o histórico: tokens da cadeia anterior dão 401 sem revogar a nova', async () => {
      const first = await login();
      await refresh(first.refreshToken);
      const fresh = await login();

      expect((await refresh(first.refreshToken)).status).toBe(401);
      expect((await refresh(fresh.refreshToken)).status).toBe(200);
    });

    it('o novo access token carrega os papéis atuais (mudança de papel vale no refresh seguinte)', async () => {
      const first = await login();
      await ctx.userModel.updateOne(
        { email: EMAIL },
        { $set: { roles: ['USER', 'ADMIN'] } },
      );

      const res = await refresh(first.refreshToken);

      const claims = ctx.app
        .get(JwtService)
        .verify<Record<string, unknown>>(res.body.accessToken);
      expect(claims.roles).toEqual(['USER', 'ADMIN']);
    });

    it(`rate limit por usuário: ${MAX_REFRESHES_PER_USER} refreshes passam e o seguinte responde 429 com Retry-After`, async () => {
      let token = (await login()).refreshToken;
      for (let i = 0; i < MAX_REFRESHES_PER_USER; i++) {
        const ok = await refresh(token);
        expect(ok.status).toBe(200);
        token = ok.body.refreshToken;
      }

      const limited = await refresh(token);

      expect(limited.status).toBe(429);
      const retryAfter = Number(limited.headers['retry-after']);
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(60);
      // O 429 não consome o token: depois da janela ele continua válido.
      await ctx.redis.del(`rl:refresh:user:${userId}`);
      expect((await refresh(token)).status).toBe(200);
    });
  });
});
