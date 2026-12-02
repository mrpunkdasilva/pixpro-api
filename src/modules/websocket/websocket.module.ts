import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { MetricsModule } from '../metrics/metrics.module';
import { UsersModule } from '../users/users.module';
import { WsAuthService } from './ws-auth.service';
import { WsConnectionRegistry } from './ws-connection-registry';
import { WsMessageValidator } from './ws-message-validator';
import { WsMetricsService } from './ws-metrics.service';
import {
  WS_SECURITY_CONFIG,
  resolveWsSecurityConfig,
} from './ws-security.config';
import { WssServer } from './wss.server';

@Module({
  imports: [
    UsersModule,
    MetricsModule,
    // Mesma assinatura (HS256) e segredo da API REST para validar o token no handshake.
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: { algorithm: 'HS256' },
      }),
    }),
  ],
  providers: [
    {
      provide: WS_SECURITY_CONFIG,
      useFactory: resolveWsSecurityConfig,
      inject: [ConfigService],
    },
    WsAuthService,
    WsConnectionRegistry,
    WsMessageValidator,
    WsMetricsService,
    WssServer,
  ],
  exports: [WsMetricsService, WsConnectionRegistry],
})
export class WebSocketModule {}
