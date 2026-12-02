import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule as PinoLoggerModule } from 'nestjs-pino';
import { buildPinoOptions } from './logger.config';

/** Configura o nestjs-pino de forma assíncrona a partir do ConfigService. */
@Module({
  imports: [
    PinoLoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const nodeEnv = config.get<string>('NODE_ENV', 'development');

        return {
          pinoHttp: buildPinoOptions({
            nodeEnv,
            level: config.get<string>('LOG_LEVEL', 'info'),
            pretty: config.get<boolean>(
              'LOG_PRETTY',
              nodeEnv === 'development',
            ),
            file: config.get<string>('LOG_FILE') || undefined,
          }),
        };
      },
    }),
  ],
  exports: [PinoLoggerModule],
})
export class LoggerModule {}
