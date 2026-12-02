import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KafkaChecker } from './checkers/kafka.checker';
import { MongoChecker } from './checkers/mongo.checker';
import { RedisChecker } from './checkers/redis.checker';
import { UsersReadChecker } from './checkers/users-read.checker';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import {
  DEPENDENCY_CHECKERS,
  DependencyChecker,
  HEALTH_TIMEOUT_MS,
} from './health.types';

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: HEALTH_TIMEOUT_MS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.get<number>('HEALTH_CHECK_TIMEOUT_MS', 1000),
    },
    MongoChecker,
    RedisChecker,
    KafkaChecker,
    UsersReadChecker,
    {
      // Nova dependência = novo checker aqui; o service não muda (OCP).
      provide: DEPENDENCY_CHECKERS,
      inject: [MongoChecker, RedisChecker, KafkaChecker, UsersReadChecker],
      useFactory: (...checkers: DependencyChecker[]) => checkers,
    },
    HealthService,
  ],
  exports: [HealthService],
})
export class HealthModule {}
