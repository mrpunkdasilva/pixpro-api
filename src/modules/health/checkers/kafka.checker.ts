import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DependencyChecker, HEALTH_TIMEOUT_MS } from '../health.types';
import { Endpoint, tcpProbe } from '../tcp-probe';

// O módulo de eventos (US-013) ainda não existe e não expõe estado de conexão.
// Enquanto isso, o broker é verificado por alcançabilidade TCP. Quando o módulo
// existir, basta trocar este checker por um que leia o estado dele (DIP).
@Injectable()
export class KafkaChecker implements DependencyChecker {
  readonly name = 'kafka';

  constructor(
    private readonly config: ConfigService,
    @Inject(HEALTH_TIMEOUT_MS) private readonly timeoutMs: number,
  ) {}

  // Considera o broker disponível quando ao menos um endpoint aceita conexão TCP.
  async check(): Promise<void> {
    const brokers = this.brokers();
    if (brokers.length === 0) throw new Error('no kafka broker configured');

    // Basta um broker alcançável.
    await Promise.any(
      brokers.map((broker) => tcpProbe(broker, { timeoutMs: this.timeoutMs })),
    );
  }

  private brokers(): Endpoint[] {
    return this.config
      .get<string>('KAFKA_BROKERS', 'localhost:9092')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [host, port] = entry.split(':');
        return { host, port: Number(port) || 9092 };
      });
  }
}
