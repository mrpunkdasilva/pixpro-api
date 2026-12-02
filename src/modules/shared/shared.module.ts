import { Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { DatabaseModule } from './database/database.module';
import { GlobalExceptionFilter } from './errors/filters/global-exception.filter';
import { LoggerModule } from './logging/logger.module';

/** Disponibiliza dependências comuns e registra filtro e pipe globais do NestJS. */
@Global()
@Module({
  imports: [DatabaseModule, LoggerModule],
  providers: [
    // APP_FILTER faz esta implementação valer para a aplicação inteira.
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
  ],
  exports: [DatabaseModule],
})
export class SharedModule {}
