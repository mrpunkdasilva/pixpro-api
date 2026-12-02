import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import {
  AUDIT_RETENTION_CONFIG,
  resolveAuditRetentionConfig,
} from './audit-retention.config';
import { AuditRetentionJob } from './audit-retention.job';
import { AuditController } from './audit.controller';
import { AuditInterceptor } from './audit.interceptor';
import { AuditLog, AuditLogSchema } from './audit.schema';
import { AuditService } from './audit.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AuditLog.name, schema: AuditLogSchema },
    ]),
  ],
  controllers: [AuditController],
  providers: [
    AuditService,
    AuditRetentionJob,
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    {
      provide: AUDIT_RETENTION_CONFIG,
      inject: [ConfigService],
      useFactory: resolveAuditRetentionConfig,
    },
  ],
  exports: [AuditService, MongooseModule],
})
export class AuditModule {}
