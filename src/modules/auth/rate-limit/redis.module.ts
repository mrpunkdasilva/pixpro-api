import { Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

// Cliente ioredis lido de REDIS_URL. Se REDIS_URL não existir no ambiente,
// monta a URL com REDIS_HOST/REDIS_PORT (que já existem na configuração).
export function createRedisClient(config: ConfigService): Redis {
  const url =
    config.get<string>('REDIS_URL') ??
    `redis://${config.get<string>('REDIS_HOST', 'localhost')}:${config.get<number>('REDIS_PORT', 6379)}`;
  // maxRetriesPerRequest: com o Redis fora, o comando falha rápido em vez de
  // ficar pendurado.
  return new Redis(url, { maxRetriesPerRequest: 1 });
}

@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: createRedisClient,
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly client: Redis) {}

  // Hook do ciclo de vida do Nest: encerra o cliente ao desmontar o módulo.
  async onModuleDestroy(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }
}
