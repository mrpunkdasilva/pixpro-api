import { ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of, throwError } from 'rxjs';
import { AuditAction, AuditActionOptions, readString } from './audit-actions';
import { AuditInterceptor } from './audit.interceptor';

const options: AuditActionOptions = {
  action: 'auth.login_succeeded',
  failedAction: 'auth.login_failed',
  targetType: 'user',
  targetId: ({ result, request }) =>
    readString(result, ['user', 'id']) ??
    (typeof request.body?.email === 'string' ? request.body.email : ''),
  targetEmail: ({ result, request }) =>
    readString(result, ['user', 'email']) ??
    (typeof request.body?.email === 'string' ? request.body.email : undefined),
  metadata: () => ({ source: 'password' }),
};

const contextFor = (request: Record<string, unknown>): ExecutionContext =>
  ({
    getHandler: () => () => undefined,
    getClass: () => class TestController {},
    switchToHttp: () => ({ getRequest: () => request }),
  }) as unknown as ExecutionContext;

describe('AuditInterceptor', () => {
  let audit: { record: jest.Mock };
  let reflector: { getAllAndOverride: jest.Mock };
  let interceptor: AuditInterceptor;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    reflector = { getAllAndOverride: jest.fn().mockReturnValue(options) };
    interceptor = new AuditInterceptor(
      reflector as unknown as Reflector,
      audit as never,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('records the successful action with safe metadata', async () => {
    const request = {
      user: undefined,
      body: { email: 'maria@example.com', password: 'secret' },
      params: {},
    };
    const result = {
      user: { id: 'u-1', email: 'maria@example.com' },
      accessToken: 'jwt',
    };

    await firstValueFrom(
      interceptor.intercept(contextFor(request), {
        handle: () => of(result),
      }),
    );

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.login_succeeded',
        actorEmail: 'maria@example.com',
        targetId: 'u-1',
        targetEmail: 'maria@example.com',
        targetType: 'user',
        metadata: { source: 'password', failed: false },
      }),
    );
    expect(JSON.stringify(audit.record.mock.calls[0][0])).not.toContain(
      'secret',
    );
  });

  it('records the failed action without breaking the original error', async () => {
    const request = {
      body: { email: 'maria@example.com', password: 'secret' },
      params: {},
    };

    await expect(
      firstValueFrom(
        interceptor.intercept(contextFor(request), {
          handle: () => throwError(() => new Error('invalid')),
        }),
      ),
    ).rejects.toThrow('invalid');

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.login_failed',
        targetEmail: 'maria@example.com',
        metadata: { source: 'password', failed: true },
      }),
    );
  });

  it('skips routes without the audit decorator', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);
    await firstValueFrom(
      interceptor.intercept(contextFor({}), { handle: () => of(1) }),
    );
    expect(audit.record).not.toHaveBeenCalled();
    expect(AuditAction({ ...options })).toBeDefined();
  });

  it('never fails the operation when audit persistence fails', async () => {
    audit.record.mockRejectedValueOnce(new Error('mongo down'));
    const request = { user: { id: 'admin-1', email: 'admin@example.com' } };

    await expect(
      firstValueFrom(
        interceptor.intercept(contextFor(request), {
          handle: () => of({ ok: true }),
        }),
      ),
    ).resolves.toEqual({ ok: true });
  });
});
