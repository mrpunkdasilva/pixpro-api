import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from './redis.module';

// US-018: limites fixos de refresh POR USUÁRIO: 10 por minuto. Um cliente
// legítimo renova ~1 vez a cada 15 min (validade do access token), então isso
// só barra loops/abuso.
export const MAX_REFRESHES_PER_USER = 10;
export const REFRESH_WINDOW_SECONDS = 60;
export const REFRESH_RATE_LIMITED =
  'Muitas renovações de sessão. Tente novamente mais tarde.';

export interface RefreshLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

// 429 com o tempo de espera, para o controller enviar o header Retry-After.
export class RefreshRateLimitedException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(REFRESH_RATE_LIMITED, HttpStatus.TOO_MANY_REQUESTS);
  }
}

// Mesmo padrão dos outros limiters (INCR + EXPIRE NX em MULTI), com a chave
//   rl:refresh:user:<userId>
// Cada TENTATIVA de refresh com um token que pertence ao usuário conta.
@Injectable()
export class RefreshRateLimiterService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /** Conta a tentativa do usuário e retorna o tempo restante para nova janela. */
  async consume(userId: string): Promise<RefreshLimitResult> {
    const key = `rl:refresh:user:${userId}`;
    const results = await this.redis
      .multi()
      .incr(key)
      .expire(key, REFRESH_WINDOW_SECONDS, 'NX')
      .ttl(key)
      .exec();
    if (!results || results.some(([err]) => err)) {
      throw new Error('Falha ao registrar a tentativa de refresh no Redis');
    }

    const count = Number(results[0][1]);
    const ttl = Number(results[2][1]);
    return {
      allowed: count <= MAX_REFRESHES_PER_USER,
      retryAfterSeconds: ttl > 0 ? ttl : REFRESH_WINDOW_SECONDS,
    };
  }
}
