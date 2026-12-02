import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { existsSync, readFileSync } from 'fs';
import { Logger } from 'nestjs-pino';
import { resolve } from 'path';
import type { SecureVersion } from 'tls';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

for (const envFile of ['.env.local', '.env']) {
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

/** Cria a aplicação NestJS, configura a documentação HTTP e inicia o servidor. */
async function bootstrap(): Promise<void> {
  // Objeto tipado separadamente para incluir minVersion (não declarado em HttpsOptions do Nest).
  const httpsOptions = {
    cert: readFileSync(
      resolve(process.env.TLS_CERT_PATH ?? './certs/cert.pem'),
    ),
    key: readFileSync(resolve(process.env.TLS_KEY_PATH ?? './certs/key.pem')),
    // Exige TLS moderno também no endpoint WSS.
    minVersion: (process.env.TLS_MIN_VERSION ?? 'TLSv1.2') as SecureVersion,
  };
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    httpsOptions,
  });

  // Substitui o logger inicial pelo Pino do NestJS e aplica políticas comuns às rotas.
  app.useLogger(app.get(Logger));
  configureApp(app);

  const config = app.get(ConfigService);
  const port = config.get<number>('PORT', 3000);
  const nodeEnv = config.get<string>('NODE_ENV', 'development');

  if (nodeEnv !== 'test') {
    // O Swagger gera o contrato OpenAPI em runtime; em testes, a rota é omitida.
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('PixPro API')
        .setDescription(
          'PixPro platform API: authentication, images, projects and processing.',
        )
        .setVersion('1.0')
        .addBearerAuth(
          { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          'bearer',
        )
        .build(),
    );
    SwaggerModule.setup('api/docs', app, document, {
      jsonDocumentUrl: 'api/docs/openapi.json',
    });
  }

  await app.listen(port, '0.0.0.0');

  app
    .get(Logger)
    .log(`API listening on https://localhost:${port}/api`, 'Bootstrap');
}

void bootstrap();
