import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersController } from './users.controller';
import { UsersMeController } from './users-me.controller';
import { UsersService } from './users.service';
import { User, UserSchema } from './schemas/user.schema';
import { ConfigService } from '@nestjs/config';
import { RedisModule } from '../auth/rate-limit/redis.module';
import { KafkaService } from '../events/kafka.service';
import { ProcessingModule } from '../processing/processing.module';
import { EventProcessingService } from '../processing/event-processing.service';
import {
  UserProjection,
  UserProjectionSchema,
  USERS_KAFKA,
  USERS_READ_CONNECTION,
} from './cqrs/user-projection.schema';
import { UserQueryCache } from './cqrs/user-query-cache';
import { UserProjector } from './cqrs/user-projector';
import { UsersOutbox } from './cqrs/users-outbox';
import { UsersReadService } from './cqrs/users-read.service';
import {
  CreateUserHandler,
  UpdateUserHandler,
  DeleteUserHandler,
  ListUsersHandler,
  GetUserHandler,
} from './cqrs/users.handlers';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
    // A conexão nomeada mantém a projeção de leitura separada do modelo de escrita.
    MongooseModule.forFeature(
      [{ name: UserProjection.name, schema: UserProjectionSchema }],
      USERS_READ_CONNECTION,
    ),
    RedisModule,
    ProcessingModule,
  ],
  controllers: [UsersMeController, UsersController],
  providers: [
    UsersService,
    UserQueryCache,
    UserProjector,
    UsersOutbox,
    UsersReadService,
    CreateUserHandler,
    UpdateUserHandler,
    DeleteUserHandler,
    ListUsersHandler,
    GetUserHandler,
    {
      provide: USERS_KAFKA,
      inject: [ConfigService, UserProjector, EventProcessingService],
      useFactory: (
        config: ConfigService,
        projector: UserProjector,
        processing: EventProcessingService,
      ) => {
        const kafka = new KafkaService({
          brokers: config
            .get<string>('KAFKA_BROKERS', 'localhost:9094')
            .split(',')
            .map((b) => b.trim())
            .filter(Boolean),
          clientId: `${config.get<string>('KAFKA_CLIENT_ID', 'pixpro-api')}-users`,
          groupId: config.get<string>(
            'KAFKA_USERS_GROUP_ID',
            'pixpro-users-projection',
          ),
          processingTopic: config.get<string>(
            'KAFKA_USERS_TOPIC',
            'pixpro.users.events',
          ),
          deadLetterTopic: config.get<string>(
            'KAFKA_USERS_DLQ_TOPIC',
            'pixpro.users.dlq',
          ),
          enabled: config.get<string>('NODE_ENV') !== 'test',
        });
        // Inscreve o consumidor antes da conexão para não perder eventos iniciais.
        kafka.subscribe((event) =>
          processing.processWithRetry(event, () => projector.apply(event), {
            circuitBreakerKey: 'users-read-projection',
          }),
        );
        return kafka;
      },
    },
  ],
  exports: [UsersService, MongooseModule],
})
export class UsersModule {}
