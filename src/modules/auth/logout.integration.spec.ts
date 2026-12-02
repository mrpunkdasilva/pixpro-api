import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { EventPublisher } from '../events/event-publisher';
import { InMemoryEventPublisher } from '../events/in-memory-event-publisher';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';

// US-016: POST /api/auth/logout com MongoDB e Redis REAIS.
// Este arquivo escuta em 127.0.0.24 (contadores só dele).
const IP = '127.0.0.24';
const EMAIL = 'ana@logout.test';
const EMAIL_FILTER = { email: /@logout\.test$/ };
const PASSWORD = 'Senha1234';

interface Tokens {
  accessToken: string;
  refreshToken: string;
}

describe('POST /api/auth/logout (integração)', () => {
  let ctx: AuthIntegrationApp;
  let publisher: InMemoryEventPublisher;

  const logout = (accessToken?: string) => {
    const req = ctx.post('/api/auth/logout');
    return accessToken
      ? req.set('Authorization', `Bearer ${accessToken}`)
      : req;
  };
  const refresh = (refreshToken: string) =>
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
    ctx.userModel.findOne({ email: EMAIL }).select('+refreshTokenHash');
  const clearRedis = () =>
    ctx.redis.del(`rl:register:ip:${IP}`, `login:fail:ip:${IP}`);

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    publisher = ctx.app.get<InMemoryEventPublisher>(EventPublisher, {
      strict: false,
    });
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
    publisher.clear();
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await ctx.userModel.deleteMany(EMAIL_FILTER);
    await clearRedis();
    await ctx.app.close();
  });

  it('com access token válido retorna 204 sem corpo e remove o refresh token', async () => {
    const { accessToken } = await login();

    const res = await logout(accessToken);

    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    const stored = await storedUser();
    expect(stored?.refreshTokenHash).toBeUndefined();
    expect(stored?.refreshTokenExpiresAt).toBeUndefined();
  });

  it('depois do logout, o refresh retorna 401', async () => {
    const { accessToken, refreshToken } = await login();
    await logout(accessToken);

    const res = await refresh(refreshToken);

    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Refresh token inválido.');
  });

  it('é idempotente: logout duas vezes retorna 204 nas duas', async () => {
    const { accessToken } = await login();

    expect((await logout(accessToken)).status).toBe(204);
    expect((await logout(accessToken)).status).toBe(204);
  });

  it('sem access token retorna 401 e não mexe no refresh token', async () => {
    const { refreshToken } = await login();

    const res = await logout();

    expect(res.status).toBe(401);
    expect((await refresh(refreshToken)).status).toBe(200);
  });

  it.each([
    ['malformado', 'nao-e-um-jwt'],
    [
      'assinado com outro segredo',
      new JwtService({
        secret: 'outro-segredo-com-mais-de-32-caracteres',
      }).sign({ sub: 'x', email: 'x@x.com', roles: ['USER'] }),
    ],
  ])('access token %s retorna 401', async (_label, token) => {
    expect((await logout(token)).status).toBe(401);
  });

  it('access token expirado retorna 401', async () => {
    await login();
    const user = await storedUser();
    const expired = ctx.app
      .get(JwtService)
      .sign(
        { sub: user!._id.toString(), email: EMAIL, roles: ['USER'] },
        { expiresIn: -10 },
      );

    expect((await logout(expired)).status).toBe(401);
  });

  it('audita user.logged_out com userId e timestamp, sem tokens no payload nem nos logs', async () => {
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((m) =>
      jest.spyOn(Logger.prototype, m),
    );
    const { accessToken, refreshToken } = await login();
    const userId = (await storedUser())!._id.toString();
    const before = Date.now();

    await logout(accessToken);

    expect(publisher.published).toEqual([
      {
        topic: 'users',
        payload: {
          type: 'user.logged_out',
          userId,
          occurredAt: expect.any(String),
        },
      },
    ]);
    const at = Date.parse(publisher.published[0].payload.occurredAt as string);
    expect(at).toBeGreaterThanOrEqual(before);

    const logged = JSON.stringify(spies.map((s) => s.mock.calls));
    expect(logged).toContain(`Logout realizado: userId=${userId}`);
    expect(logged).not.toContain(accessToken);
    expect(logged).not.toContain(refreshToken);
  });
});
