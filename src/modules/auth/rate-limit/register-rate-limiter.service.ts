import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from './redis.module';

// Limites fixos: 5 registros por IP em 1 hora.
export const MAX_REGISTERS_BY_IP = 5;
export const REGISTER_WINDOW_SECONDS = 60 * 60;

export interface RegisterLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

// Mesmo padrão do limiter de login (INCR + EXPIRE NX no Redis), com a chave
//   rl:register:ip:<ip>
// Cada TENTATIVA conta (a contagem acontece antes de criar o usuário, então
// não depende do resultado) e nenhum sucesso zera o contador.
@Injectable()
export class RegisterRateLimiterService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /** Conta a tentativa atomicamente e informa se ainda cabe na janela. */
  async consume(ip: string): Promise<RegisterLimitResult> {
    const key = `rl:register:ip:${ip}`;
    // INCR e EXPIRE NX (TTL só na primeira tentativa da janela) vão juntos
    // (MULTI), então nunca sobra chave sem expiração.
    const results = await this.redis
      .multi()
      .incr(key)
      .expire(key, REGISTER_WINDOW_SECONDS, 'NX')
      .ttl(key)
      .exec();
    if (!results || results.some(([err]) => err)) {
      throw new Error('Falha ao registrar a tentativa de cadastro no Redis');
    }

    const count = Number(results[0][1]);
    const ttl = Number(results[2][1]);
    return {
      allowed: count <= MAX_REGISTERS_BY_IP,
      retryAfterSeconds: ttl > 0 ? ttl : REGISTER_WINDOW_SECONDS,
    };
  }
}
