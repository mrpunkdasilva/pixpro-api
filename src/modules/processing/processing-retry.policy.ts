export type ProcessingFailureType = 'transient' | 'permanent' | 'cancellation';

export type ProcessingFailure = {
  code: string;
  message: string;
  stage: string;
  type?: ProcessingFailureType;
  retryable?: boolean;
  retryCount?: number;
  maxRetries?: number;
};

export type ProcessingEventEnvelope<T = unknown> = {
  eventId: string;
  type: string;
  version: number;
  occurredAt: string;
  correlationId: string;
  payload: T;
};

const TRANSIENT_CODES = new Set([
  'PROVIDER_TIMEOUT',
  'NETWORK_TIMEOUT',
  'SERVICE_UNAVAILABLE',
  'RATE_LIMITED',
  'TEMPORARY_FAILURE',
  'RETRYABLE_ERROR',
]);

const PERMANENT_CODES = new Set([
  'INVALID_INPUT',
  'UNSUPPORTED_FORMAT',
  'VALIDATION_ERROR',
  'AUTHORIZATION_FAILED',
  'UNSUPPORTED_MODEL',
  'NO_HANDLER_REGISTERED',
]);

const CANCELLATION_CODES = new Set(['USER_CANCELLED', 'PROCESSING_CANCELLED']);

// Converte códigos conhecidos em categorias que determinam a política de repetição.
export function classifyProcessingFailure(
  failure: Omit<ProcessingFailure, 'type' | 'retryable' | 'retryCount'>,
): ProcessingFailure {
  const code = failure.code?.toUpperCase() ?? '';

  if (CANCELLATION_CODES.has(code)) {
    return {
      ...failure,
      type: 'cancellation',
      retryable: false,
      retryCount: 0,
    };
  }

  if (PERMANENT_CODES.has(code)) {
    return {
      ...failure,
      type: 'permanent',
      retryable: false,
      retryCount: 0,
    };
  }

  if (TRANSIENT_CODES.has(code)) {
    return {
      ...failure,
      type: 'transient',
      retryable: true,
      retryCount: 0,
    };
  }

  return {
    ...failure,
    type: 'transient',
    retryable: true,
    retryCount: 0,
  };
}

// Calcula backoff exponencial a partir do índice da tentativa (iniciado em zero).
export function getRetryDelayMs(attempt: number): number {
  return 1000 * 2 ** attempt;
}

// Respeita tanto a possibilidade de retry da falha quanto o limite configurado.
export function shouldRetryProcessingFailure(
  failure: ProcessingFailure,
  maxRetries = 3,
): boolean {
  const retryCount = failure.retryCount ?? 0;
  const resolvedMaxRetries = failure.maxRetries ?? maxRetries;

  return Boolean(failure.retryable) && retryCount < resolvedMaxRetries;
}
