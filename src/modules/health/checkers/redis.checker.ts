import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DependencyChecker, HEALTH_TIMEOUT_MS } from '../health.types';
import { tcpProbe } from '../tcp-probe';

@Injectable()
export class RedisChecker implements DependencyChecker {
  readonly name = 'redis';

  constructor(
    private readonly config: ConfigService,
    @Inject(HEALTH_TIMEOUT_MS) private readonly timeoutMs: number,
  ) {}

  // PING do protocolo RESP: um Redis ativo responde "+PONG".
  check(): Promise<void> {
    return tcpProbe(
      {
        host: this.config.get<string>('REDIS_HOST', 'localhost'),
        port: this.config.get<number>('REDIS_PORT', 6379),
      },
      {
        send: 'PING\r\n',
        accept: (reply) => reply.startsWith('+PONG'),
        timeoutMs: this.timeoutMs,
      },
    );
  }
}
