export type DependencyStatus = 'up' | 'down';

export interface HealthReport {
  status: 'ok' | 'error';
  timestamp: string;
  checks: Record<string, DependencyStatus>;
}

// Contrato de cada dependência verificável (ISP/DIP): o service só conhece isto.
// check() resolve quando a dependência está ativa e rejeita quando não está.
export interface DependencyChecker {
  readonly name: string;
  check(): Promise<void>;
}

export const DEPENDENCY_CHECKERS = Symbol('DEPENDENCY_CHECKERS');
export const HEALTH_TIMEOUT_MS = Symbol('HEALTH_TIMEOUT_MS');
