import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';

// Item 1: rate limit de registro por IP (5 por hora), com MongoDB e Redis
// REAIS. Este arquivo escuta em 127.0.0.21: esse é o IP visto pela API e o
// contador é só dele (rl:register:ip:127.0.0.21).
const IP = '127.0.0.21';
const KEY = `rl:register:ip:${IP}`;
const EMAIL_FILTER = { email: /@regrl\.test$/ };

describe('POST /api/auth/register: rate limit por IP (integração)', () => {
  let ctx: AuthIntegrationApp;

  const register = (email: string) =>
    ctx.post('/api/auth/register', {
      name: 'Ana Silva',
      email,
      password: 'Senha1234',
    });

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
  });

  beforeEach(async () => {
    await ctx.userModel.deleteMany(EMAIL_FILTER);
    await ctx.redis.del(KEY);
  });

  afterAll(async () => {
    await ctx.userModel.deleteMany(EMAIL_FILTER);
    await ctx.redis.del(KEY);
    await ctx.app.close();
  });

  it('os 5 primeiros cadastros do IP passam e o 6º responde 429 com Retry-After', async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 5; i++) {
      statuses.push((await register(`user${i}@regrl.test`)).status);
    }

    const sixth = await register('user6@regrl.test');

    expect(statuses).toEqual([201, 201, 201, 201, 201]);
    expect(sixth.status).toBe(429);
    const retryAfter = Number(sixth.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(3600);
  });

  it('o cadastro bloqueado não cria o usuário', async () => {
    for (let i = 1; i <= 5; i++) await register(`user${i}@regrl.test`);

    await register('user6@regrl.test');

    expect(
      await ctx.userModel.countDocuments({ email: 'user6@regrl.test' }),
    ).toBe(0);
  });

  it('usa a chave rl:register:ip:<ip> com janela de 1 hora', async () => {
    await register('user1@regrl.test');

    expect(await ctx.redis.get(KEY)).toBe('1');
    const ttl = await ctx.redis.ttl(KEY);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(3600);
  });
});
