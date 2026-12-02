import type Redis from 'ioredis';
import {
  MAX_REFRESHES_PER_USER,
  REFRESH_WINDOW_SECONDS,
  RefreshRateLimitedException,
  RefreshRateLimiterService,
} from './refresh-rate-limiter.service';

// Redis falso com só o necessário para MULTI incr/expire/ttl.
function fakeRedis(results: [Error | null, unknown][] | null) {
  const chain = {
    incr: jest.fn().mockReturnThis(),
    expire: jest.fn().mockReturnThis(),
    ttl: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(results),
  };
  return { redis: { multi: () => chain } as unknown as Redis, chain };
}

describe('RefreshRateLimiterService', () => {
  it('usa a chave por usuário com INCR + EXPIRE NX da janela', async () => {
    const { redis, chain } = fakeRedis([
      [null, 1],
      [null, 1],
      [null, REFRESH_WINDOW_SECONDS],
    ]);

    await new RefreshRateLimiterService(redis).consume('u1');

    expect(chain.incr).toHaveBeenCalledWith('rl:refresh:user:u1');
    expect(chain.expire).toHaveBeenCalledWith(
      'rl:refresh:user:u1',
      REFRESH_WINDOW_SECONDS,
      'NX',
    );
  });

  it(`permite até ${MAX_REFRESHES_PER_USER} e bloqueia o seguinte com o TTL restante`, async () => {
    const atLimit = fakeRedis([
      [null, MAX_REFRESHES_PER_USER],
      [null, 0],
      [null, 30],
    ]);
    const over = fakeRedis([
      [null, MAX_REFRESHES_PER_USER + 1],
      [null, 0],
      [null, 30],
    ]);

    await expect(
      new RefreshRateLimiterService(atLimit.redis).consume('u1'),
    ).resolves.toEqual({ allowed: true, retryAfterSeconds: 30 });
    await expect(
      new RefreshRateLimiterService(over.redis).consume('u1'),
    ).resolves.toEqual({ allowed: false, retryAfterSeconds: 30 });
  });

  it('sem TTL válido, usa a janela inteira como Retry-After', async () => {
    const { redis } = fakeRedis([
      [null, 1],
      [null, 1],
      [null, -1],
    ]);

    const result = await new RefreshRateLimiterService(redis).consume('u1');

    expect(result.retryAfterSeconds).toBe(REFRESH_WINDOW_SECONDS);
  });

  it.each([
    ['exec nulo', null],
    [
      'erro em um comando',
      [
        [new Error('x'), null],
        [null, 1],
        [null, 1],
      ],
    ],
  ])('falha explicitamente quando o Redis falha (%s)', async (_n, results) => {
    const { redis } = fakeRedis(results as [Error | null, unknown][] | null);

    await expect(
      new RefreshRateLimiterService(redis).consume('u1'),
    ).rejects.toThrow('Falha ao registrar a tentativa de refresh no Redis');
  });

  it('RefreshRateLimitedException é um 429 com o tempo de espera', () => {
    const err = new RefreshRateLimitedException(17);

    expect(err.getStatus()).toBe(429);
    expect(err.retryAfterSeconds).toBe(17);
  });
});
