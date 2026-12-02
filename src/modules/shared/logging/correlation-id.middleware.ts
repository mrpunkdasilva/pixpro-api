import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { metricRoute } from '../../metrics/metric-route';
import { CORRELATION_ID_HEADER, requestContext } from './correlation-context';

// Aceita apenas IDs "seguros" vindos do cliente, evitando log injection.
const VALID_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function resolveCorrelationId(req: Request): string {
  const incoming = req.headers[CORRELATION_ID_HEADER];
  const value = Array.isArray(incoming) ? incoming[0] : incoming;
  return value && VALID_ID.test(value) ? value : randomUUID();
}

export interface RequestMetricsObserver {
  observeHttp(
    method: string,
    route: string,
    status: number,
    durationSeconds: number,
  ): void;
}

// getLogger é lazy: PinoLogger.root só existe após o app.init().
/** Cria middleware que propaga um ID de correlação e registra o fim da requisição. */
export function createCorrelationIdMiddleware(
  getLogger: () => Logger,
  getMetrics?: () => RequestMetricsObserver | undefined,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const correlationId = resolveCorrelationId(req);
    const start = process.hrtime.bigint();

    req.id = correlationId;
    res.setHeader('X-Request-Id', correlationId);

    requestContext.run({ correlationId }, () => {
      res.once('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
        try {
          getMetrics?.()?.observeHttp(
            req.method,
            metricRoute(req),
            res.statusCode,
            durationMs / 1000,
          );
        } catch (error) {
          getLogger().warn(
            {
              error: error instanceof Error ? error.message : String(error),
            },
            'Falha ao observar métricas HTTP',
          );
        }
        // Reentra no contexto: o listener 'finish' pode rodar fora do ALS.
        requestContext.run({ correlationId }, () =>
          getLogger().info(
            {
              method: req.method,
              path: req.originalUrl.split('?')[0],
              status: res.statusCode,
              durationMs: Math.round(durationMs * 100) / 100,
            },
            'request completed',
          ),
        );
      });
      next();
    });
  };
}
