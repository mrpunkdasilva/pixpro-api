import { Injectable } from '@nestjs/common';

export type CircuitBreakerState = 'closed' | 'open' | 'half-open';

export type CircuitBreakerOptions = {
  failureThreshold?: number;
  resetTimeoutMs?: number;
};

export class CircuitOpenError extends Error {
  constructor() {
    super('Circuit breaker is open');
    this.name = 'CircuitOpenError';
  }
}

export class CircuitBreaker {
  private state: CircuitBreakerState = 'closed';
  private consecutiveFailures = 0;
  private openedAt = 0;
  private halfOpenCallInFlight = false;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.resetTimeoutMs = options.resetTimeoutMs ?? 30_000;
  }

  // Atualiza o estado se expirou o período aberto antes de reportá-lo.
  getState(): CircuitBreakerState {
    this.refreshState();
    return this.state;
  }

  // Bloqueia chamadas enquanto aberto e permite uma única sonda no estado half-open.
  async execute<T>(operation: () => Promise<T>): Promise<T> {
    this.refreshState();

    if (this.state === 'open') {
      throw new CircuitOpenError();
    }

    const isHalfOpenProbe = this.state === 'half-open';
    if (isHalfOpenProbe) {
      if (this.halfOpenCallInFlight) {
        throw new CircuitOpenError();
      }
      this.halfOpenCallInFlight = true;
    }

    try {
      const result = await operation();
      this.consecutiveFailures = 0;
      this.state = 'closed';
      return result;
    } catch (error) {
      this.consecutiveFailures += 1;
      if (
        isHalfOpenProbe ||
        this.consecutiveFailures >= this.failureThreshold
      ) {
        this.open();
      }
      throw error;
    } finally {
      if (isHalfOpenProbe) {
        this.halfOpenCallInFlight = false;
      }
    }
  }

  private refreshState(): void {
    if (
      this.state === 'open' &&
      Date.now() - this.openedAt >= this.resetTimeoutMs
    ) {
      this.state = 'half-open';
    }
  }

  private open(): void {
    this.state = 'open';
    this.openedAt = Date.now();
  }
}

@Injectable()
export class CircuitBreakerRegistry {
  private readonly breakers = new Map<string, CircuitBreaker>();

  // Mantém um disjuntor independente por chave de serviço/provedor.
  execute<T>(key: string, operation: () => Promise<T>): Promise<T> {
    return this.getBreaker(key).execute(operation);
  }

  // Expõe o estado do disjuntor associado à chave, criando-o se necessário.
  getState(key: string): CircuitBreakerState {
    return this.getBreaker(key).getState();
  }

  private getBreaker(key: string): CircuitBreaker {
    let breaker = this.breakers.get(key);
    if (!breaker) {
      breaker = new CircuitBreaker();
      this.breakers.set(key, breaker);
    }
    return breaker;
  }
}
