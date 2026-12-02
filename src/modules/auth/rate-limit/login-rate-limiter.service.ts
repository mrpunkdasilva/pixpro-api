import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from './redis.module';

// Limites fixos (sem variáveis de ambiente): 15 minutos de janela.
export const MAX_FAILS_BY_EMAIL = 5;
export const MAX_FAILS_BY_IP = 20;
export const WINDOW_SECONDS = 15 * 60;

// Conta só as FALHAS de login, por e-mail e por IP, com INCR + EXPIRE:
//   login:fail:email:<email normalizado>   login:fail:ip:<ip>
@Injectable()
export class LoginRateLimiterService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  // Bloqueia (429) quando as falhas acumuladas já atingiram o limite.
  async assertAllowed(email: string, ip: string): Promise<void> {
    const [byEmail, byIp] = await Promise.all([
      this.redis.get(this.emailKey(email)),
      this.redis.get(this.ipKey(ip)),
    ]);
    if (
      Number(byEmail ?? 0) >= MAX_FAILS_BY_EMAIL ||
      Number(byIp ?? 0) >= MAX_FAILS_BY_IP
    ) {
      throw new HttpException(
        'Muitas tentativas de login. Tente novamente mais tarde.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Incrementa os contadores de e-mail e IP após uma autenticação falha. */
  async recordFailure(email: string, ip: string): Promise<void> {
    await Promise.all([
      this.increment(this.emailKey(email)),
      this.increment(this.ipKey(ip)),
    ]);
  }

  // No sucesso zera só o contador do e-mail.
  async reset(email: string): Promise<void> {
    await this.redis.del(this.emailKey(email));
  }

  // INCR + EXPIRE (NX: só define a expiração na primeira falha da janela).
  // Os dois comandos vão juntos (MULTI), então nunca sobra chave sem TTL.
  private async increment(key: string): Promise<void> {
    const results = await this.redis
      .multi()
      .incr(key)
      .expire(key, WINDOW_SECONDS, 'NX')
      .exec();
    if (!results || results.some(([err]) => err)) {
      throw new Error('Falha ao registrar a tentativa de login no Redis');
    }
  }

  private emailKey(email: string): string {
    return `login:fail:email:${email}`;
  }

  private ipKey(ip: string): string {
    return `login:fail:ip:${ip}`;
  }
}
