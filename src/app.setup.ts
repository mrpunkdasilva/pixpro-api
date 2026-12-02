import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { raw } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { MetricsService } from './modules/metrics/metrics.service';
import { createValidationException } from './modules/shared/errors/validation-error.mapper';
import { createCorrelationIdMiddleware } from './modules/shared/logging/correlation-id.middleware';
import {
  STORAGE_WEBHOOK_MAX_BODY,
  STORAGE_WEBHOOK_ROUTE,
} from './modules/storage-lifecycle/webhook/storage-webhook.constants';

export const GLOBAL_PREFIX = 'api';

export const EXCLUDED_ROUTES = ['health', 'health/(.*)', 'health/{*path}'];

/** Registra middlewares, validação, CORS e hooks de encerramento em uma única etapa. */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get(ConfigService);

  const metrics = app.get(MetricsService);
  app.use(
    createCorrelationIdMiddleware(
      () => PinoLogger.root,
      () => metrics,
    ),
  );

  app.setGlobalPrefix(GLOBAL_PREFIX, { exclude: EXCLUDED_ROUTES });

  // A assinatura dos webhooks de storage é calculada sobre os bytes recebidos.
  // Este parser roda antes do JSON do Nest (registrado no init) e entrega o
  // corpo como Buffer; o parser JSON pula requisições já lidas.
  app.use(
    `/${GLOBAL_PREFIX}/${STORAGE_WEBHOOK_ROUTE}`,
    raw({ type: () => true, limit: STORAGE_WEBHOOK_MAX_BODY }),
  );

  // ValidationPipe transforma DTOs e rejeita propriedades não declaradas nos contratos.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
      exceptionFactory: createValidationException,
    }),
  );

  app.enableCors({
    origin: config.get<string>('CORS_ORIGIN', 'http://localhost:4200'),
    credentials: true,
    exposedHeaders: ['X-Request-Id', 'Retry-After'],
  });

  app.enableShutdownHooks();
}
