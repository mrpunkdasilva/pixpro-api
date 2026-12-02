import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { PinoLogger } from 'nestjs-pino';
import { Histogram, Registry } from 'prom-client';
import {
  DEPENDENCY_CHECKERS,
  DependencyChecker,
  HEALTH_TIMEOUT_MS,
  HealthReport,
} from './health.types';
import { TimeoutError, withTimeout } from './with-timeout';

function failureReason(error: unknown): string {
  if (error instanceof AggregateError && error.errors.length > 0) {
    const reasons = error.errors.map(failureReason);
    return reasons.every((reason) => reason === reasons[0])
      ? reasons[0]
      : 'multiple_errors';
  }
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (error instanceof TimeoutError || code === 'ETIMEDOUT') return 'timeout';
  if (code === 'ECONNREFUSED') return 'connection_refused';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'dns_error';
  return 'check_failed';
}

@Injectable()
export class HealthService {
  readonly metrics = new Registry();
  private readonly checkDuration = new Histogram({
    name: 'health_dependency_check_duration_seconds',
    help: 'Readiness dependency check duration by outcome.',
    labelNames: ['dependency', 'outcome'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [this.metrics],
  });

  constructor(
    // Interfaces são apagadas em runtime; o token explícito injeta a lista de verificadores.
    @Inject(DEPENDENCY_CHECKERS)
    private readonly checkers: DependencyChecker[],
    @Inject(HEALTH_TIMEOUT_MS) private readonly timeoutMs: number,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(HealthService.name);
  }

  // Liveness: o processo responde. Não consulta nenhuma dependência.
  live(): HealthReport {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      checks: { api: 'up' },
    };
  }

  // Readiness: todas as dependências em paralelo, cada uma com o seu timeout.
  // Executa as dependências em paralelo e aplica o timeout individual definido no módulo.
  async ready(): Promise<HealthReport> {
    const traceId = randomBytes(16).toString('hex');
    const spanId = randomBytes(8).toString('hex');
    const started = performance.now();
    const results = await Promise.all(
      this.checkers.map(async (checker) => ({
        name: checker.name,
        up: await this.run(checker, traceId, spanId),
      })),
    );

    const checks: HealthReport['checks'] = { api: 'up' };
    for (const { name, up } of results) checks[name] = up ? 'up' : 'down';

    const up = results.every((result) => result.up);
    const span = {
      traceId,
      spanId,
      operation: 'health.ready',
      outcome: up ? 'up' : 'down',
      durationMs: performance.now() - started,
    };
    if (up) this.logger.debug(span, 'readiness completed');
    else this.logger.warn(span, 'readiness completed');

    return {
      status: up ? 'ok' : 'error',
      timestamp: new Date().toISOString(),
      checks,
    };
  }

  private async run(
    checker: DependencyChecker,
    traceId: string,
    parentSpanId: string,
  ): Promise<boolean> {
    const started = performance.now();
    const spanId = randomBytes(8).toString('hex');
    let reason: string | undefined;
    try {
      await withTimeout(checker.check(), this.timeoutMs);
    } catch (error) {
      reason = failureReason(error);
    }
    const durationMs = performance.now() - started;
    const outcome = reason ? 'down' : 'up';
    this.checkDuration.observe(
      { dependency: checker.name, outcome },
      durationMs / 1000,
    );
    const span = {
      traceId,
      spanId,
      parentSpanId,
      operation: 'health.dependency.check',
      dependency: checker.name,
      durationMs,
      outcome,
    };
    if (reason) this.logger.error({ ...span, reason }, 'health check failed');
    else this.logger.debug(span, 'health check succeeded');
    return !reason;
  }
}
