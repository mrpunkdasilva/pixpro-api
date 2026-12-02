import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { createHash, randomUUID } from 'crypto';
import { REDIS_CLIENT } from '../../auth/rate-limit/redis.module';

@Injectable()
export class UserQueryCache {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /** Usa Redis best-effort, se a leitura/gravação do cache falhar, consulta a fonte. */
  async remember<T>(query: unknown, load: () => Promise<T>): Promise<T> {
    let key: string | undefined;
    try {
      const generation =
        (await this.redis.get('users:read:generation')) ?? 'initial';
      const hash = createHash('sha256')
        .update(JSON.stringify(query))
        .digest('hex');
      key = `users:read:${generation}:${hash}`;
      const cached = await this.redis.get(key);
      if (cached) return JSON.parse(cached) as T;
    } catch {
      // Cache opcional: o banco de leitura continua sendo a fonte da consulta.
      key = undefined;
    }
    const result = await load();
    if (key) {
      try {
        await this.redis.set(key, JSON.stringify(result), 'EX', 15);
      } catch {
        // Uma falha de cache não pode derrubar uma consulta bem-sucedida.
      }
    }
    return result;
  }

  /** Troca a geração da chave para invalidar em lote sem varrer o Redis. */
  async invalidate(): Promise<void> {
    // Se falhar, o consumidor retenta; entradas antigas também expiram em 15s.
    await this.redis.set('users:read:generation', randomUUID());
  }
}
