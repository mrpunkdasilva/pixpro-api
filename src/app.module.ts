import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminModule } from './modules/admin/admin.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { EventsModule } from './modules/events/events.module';
import { HealthModule } from './modules/health/health.module';
import { MetricsModule } from './modules/metrics/metrics.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ProcessingModule } from './modules/processing/processing.module';
import { envValidationSchema } from './modules/shared/config/env.validation';
import { SharedModule } from './modules/shared/shared.module';
import { USERS_READ_CONNECTION } from './modules/users/cqrs/user-projection.schema';
import { StorageModule } from './modules/storage/storage.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { ResultsModule } from './modules/results/results.module';
import { BatchesModule } from './modules/batches/batches.module';
import { ImagesModule } from './modules/images/images.module';
import { StorageLifecycleModule } from './modules/storage-lifecycle/storage-lifecycle.module';
import { UsersModule } from './modules/users/users.module';
import { WebSocketModule } from './modules/websocket/websocket.module';

/**
 * Raiz de composição do NestJS, configura dependências globais, bancos e módulos de domínio.
 */
@Module({
  imports: [
    // ConfigService disponibiliza variáveis validadas e fica disponível em toda a aplicação.
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: ['.env.local', '.env'],
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      validationSchema: envValidationSchema,
    }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      // Banco principal recebe gravações e consultas de domínio.
      useFactory: (config: ConfigService) => ({
        uri: config.get<string>(
          'MONGODB_URI',
          'mongodb://localhost:27017/pixpro',
        ),
        autoIndex: config.get<string>('NODE_ENV') !== 'production',
      }),
    }),
    MongooseModule.forRootAsync({
      connectionName: USERS_READ_CONNECTION,
      inject: [ConfigService],
      // Conexão nomeada separa as projeções de leitura de usuários do banco principal.
      useFactory: (config: ConfigService) => ({
        uri: config.getOrThrow<string>('MONGODB_READ_URI'),
        autoIndex: config.get<string>('NODE_ENV') !== 'production',
      }),
    }),
    SharedModule,
    HealthModule,
    UsersModule,
    AuthModule,
    EventsModule,
    NotificationsModule,
    ProcessingModule,
    StorageModule,
    ProjectsModule,
    BatchesModule,
    ImagesModule,
    ResultsModule,
    StorageLifecycleModule,
    WebSocketModule,
    MetricsModule,
    AuditModule,
    AdminModule,
  ],
})
export class AppModule {}
