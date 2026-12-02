import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtSignOptions } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { EventsModule } from '../events/events.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { AdminSeedService } from './admin-seed.service';
import { LoginRateLimiterService } from './rate-limit/login-rate-limiter.service';
import { RedisModule } from './rate-limit/redis.module';
import { RefreshRateLimiterService } from './rate-limit/refresh-rate-limiter.service';
import { RegisterRateLimiterService } from './rate-limit/register-rate-limiter.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';

@Module({
  imports: [
    UsersModule,
    EventsModule,
    NotificationsModule,
    RedisModule,
    PassportModule,
    // A fábrica assíncrona permite injetar ConfigService ao configurar o JWT.
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: {
          algorithm: 'HS256',
          expiresIn: config.get<string>(
            'JWT_EXPIRES_IN',
            '15m',
          ) as JwtSignOptions['expiresIn'],
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AdminSeedService,
    AuthService,
    JwtStrategy,
    LoginRateLimiterService,
    RegisterRateLimiterService,
    RefreshRateLimiterService,
  ],
})
export class AuthModule {}
