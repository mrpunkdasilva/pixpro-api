import { HttpException } from '@nestjs/common';
import { setTimeout } from 'node:timers/promises';
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  StorageOperationError,
} from '../storage/errors/storage.errors';
import { getRetryDelayMs } from './processing-retry.policy';

const MAX_RETRIES = 3;
const TEMPORARY_CODES = new Set([
  'SERVICE_UNAVAILABLE',
  'PROVIDER_TIMEOUT',
  'NETWORK_TIMEOUT',
  'RATE_LIMITED',
  'TEMPORARY_FAILURE',
  'RETRYABLE_ERROR',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
]);
const INPUT_CODES = new Set([
  'INVALID_INPUT',
  'VALIDATION_ERROR',
  'UNSUPPORTED_FORMAT',
  'UNSUPPORTED_MODEL',
]);

export function describeJobFailure(error: unknown) {
  if (
    error instanceof StorageObjectNotFoundError ||
    hasCode(error, 'ORIGINAL_UNAVAILABLE')
  ) {
    return {
      code: 'ORIGINAL_UNAVAILABLE',
      message:
        'O arquivo original não está disponível. Envie a imagem novamente.',
      transient: false,
    };
  }

  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code).toUpperCase()
      : '';
  const status =
    error instanceof HttpException ? error.getStatus() : storageStatus(error);
  if (status === 401 || status === 403 || code === 'PROVIDER_REJECTED') {
    return {
      code: 'PROVIDER_REJECTED',
      message:
        'Um serviço recusou o processamento. Informe a etapa ao suporte.',
      transient: false,
    };
  }
  const kafkaRetryable =
    typeof error === 'object' &&
    error !== null &&
    'retriable' in error &&
    error.retriable === true;
  const name = error instanceof Error ? error.name : '';
  if (
    kafkaRetryable ||
    TEMPORARY_CODES.has(code) ||
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    (error instanceof StorageOperationError && status === 0) ||
    [
      'TimeoutError',
      'AbortError',
      'CircuitOpenError',
      'MongoNetworkError',
      'MongoServerSelectionError',
    ].includes(name)
  ) {
    return {
      code: TEMPORARY_CODES.has(code) ? code : 'SERVICE_UNAVAILABLE',
      message:
        'Um serviço de processamento está temporariamente indisponível. Tente novamente.',
      transient: true,
    };
  }
  if (
    INPUT_CODES.has(code) ||
    [400, 415, 422].includes(status) ||
    error instanceof InvalidStorageKeyError
  ) {
    return {
      code: code || 'INVALID_INPUT',
      message:
        'A imagem ou a configuração não pôde ser processada. Verifique o arquivo e o modelo.',
      transient: false,
    };
  }
  return {
    code: 'PROCESSING_FAILED',
    message:
      'O processamento falhou. Tente novamente ou informe a etapa ao suporte.',
    transient: false,
  };
}

function storageStatus(error: unknown): number {
  if (!(error instanceof StorageOperationError)) return 0;
  const cause = error.cause;
  if (typeof cause !== 'object' || cause === null || !('http_code' in cause))
    return 0;
  return typeof cause.http_code === 'number' ? cause.http_code : 0;
}

function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}

export async function runJobStep<T>(
  operation: () => Promise<T>,
  retries: { count: number },
  wait: (delayMs: number) => Promise<unknown> = setTimeout,
): Promise<T> {
  for (;;) {
    try {
      return await operation();
    } catch (error) {
      if (!describeJobFailure(error).transient || retries.count >= MAX_RETRIES)
        throw error;
      const delay = getRetryDelayMs(retries.count);
      retries.count += 1;
      await wait(delay);
    }
  }
}
