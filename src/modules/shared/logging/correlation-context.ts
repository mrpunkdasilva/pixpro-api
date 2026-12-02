import { AsyncLocalStorage } from 'node:async_hooks';

export const CORRELATION_ID_HEADER = 'x-request-id';

export interface RequestContext {
  correlationId: string;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

/** Obtém o ID associado à cadeia assíncrona da requisição atual, se houver. */
export function getCorrelationId(): string | undefined {
  return requestContext.getStore()?.correlationId;
}
