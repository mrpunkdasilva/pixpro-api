import { SetMetadata } from '@nestjs/common';

export const AUDIT_ACTION_KEY = 'audit:action';

export interface AuditActionRequest {
  user?: { id?: string; email?: string };
  params?: Record<string, string>;
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  ip?: string;
}

export interface AuditActionContext {
  request: AuditActionRequest;
  result?: unknown;
}

export interface AuditActionOptions {
  action: string;
  failedAction?: string;
  targetType?: string;
  targetId: (context: AuditActionContext) => string;
  targetEmail?: (context: AuditActionContext) => string | undefined;
  targetDisplay?: (context: AuditActionContext) => string | undefined;
  metadata?: (context: AuditActionContext) => Record<string, unknown>;
}

export const readString = (
  value: unknown,
  path: readonly string[] = [],
): string | undefined => {
  let current: unknown = value;
  for (const key of path) {
    if (!current || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === 'string' && current.length > 0
    ? current
    : undefined;
};

export const AuditAction = (options: AuditActionOptions) =>
  SetMetadata(AUDIT_ACTION_KEY, options);
