import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { catchError, from, Observable, switchMap } from 'rxjs';
import {
  AuditActionContext,
  AuditActionOptions,
  AUDIT_ACTION_KEY,
} from './audit-actions';
import { AuditService } from './audit.service';

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const options = this.reflector.getAllAndOverride<AuditActionOptions>(
      AUDIT_ACTION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!options) return next.handle();

    const request = context
      .switchToHttp()
      .getRequest<AuditActionContext['request']>();
    const ctx: AuditActionContext = { request };

    return from(next.handle()).pipe(
      switchMap(async (result) => {
        ctx.result = result;
        await this.safeRecord(options, ctx, false);
        return result;
      }),
      catchError(async (error: unknown) => {
        if (options.failedAction) {
          ctx.result = undefined;
          await this.safeRecord(
            { ...options, action: options.failedAction },
            ctx,
            true,
          );
        }
        throw error;
      }),
    );
  }

  private async safeRecord(
    options: AuditActionOptions,
    ctx: AuditActionContext,
    failed: boolean,
  ): Promise<void> {
    const { request } = ctx;
    const actorId = request.user?.id ?? '';
    const actorEmail =
      request.user?.email ??
      (typeof request.body?.email === 'string' ? request.body.email : '') ??
      'anonymous';
    const targetId = options.targetId(ctx) || '';
    if (!targetId) return;

    try {
      await this.audit.record({
        actorId,
        actorEmail,
        action: options.action,
        targetId,
        targetEmail: options.targetEmail?.(ctx),
        targetDisplay: options.targetDisplay?.(ctx),
        targetType: options.targetType ?? 'resource',
        metadata: {
          ...(options.metadata?.(ctx) ?? {}),
          failed,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Falha ao auditar ${options.action}: ${(error as Error).message}`,
      );
    }
  }
}
