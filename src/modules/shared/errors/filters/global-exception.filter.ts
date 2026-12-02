import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { Request, Response } from 'express';
import type {
  ErrorResponse,
  FieldError,
} from '../interfaces/error-response.interface';

type RequestWithId = Request & {
  id?: string | number;
};

const ALLOWED_STATUSES = new Set<number>([
  400, 401, 403, 404, 405, 409, 413, 415, 422, 429, 500, 503,
]);

const MAX_REQUEST_ID_LENGTH = 128;
const REQUEST_ID_PATTERN = /^[\w.\-:]+$/;
const UNKNOWN_REQUEST_ID = 'unknown';

const MAX_CODE_LENGTH = 64;
const ALLOWED_CODES = new Set([
  'email_taken',
  'invalid_current_password',
  'invalid_password',
]);

function isFieldError(item: unknown): item is FieldError {
  return (
    typeof item === 'object' &&
    item !== null &&
    'field' in item &&
    'reason' in item &&
    typeof (item as FieldError).field === 'string' &&
    typeof (item as FieldError).reason === 'string'
  );
}

// O ValidationPipe global monta message como [{ field, messages[] }]; isso é
// convertido para FieldError[] para o 400 trazer os erros por campo.
interface PipeFieldError {
  field: string;
  messages: string[];
}

function isPipeFieldError(item: unknown): item is PipeFieldError {
  return (
    typeof item === 'object' &&
    item !== null &&
    typeof (item as PipeFieldError).field === 'string' &&
    Array.isArray((item as PipeFieldError).messages)
  );
}

/** Normaliza exceções HTTP em uma resposta estável e registra falhas com contexto. */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: PinoLogger) {}

  /** Converte a exceção capturada pelo NestJS em resposta HTTP padronizada. */
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<RequestWithId>();
    const response = ctx.getResponse<Response>();

    const originalStatus = this.getOriginalStatus(exception);
    const statusCode = ALLOWED_STATUSES.has(originalStatus)
      ? originalStatus
      : HttpStatus.INTERNAL_SERVER_ERROR;

    const exceptionBody =
      exception instanceof HttpException ? exception.getResponse() : undefined;
    const body =
      typeof exceptionBody === 'object' && exceptionBody !== null
        ? (exceptionBody as Record<string, unknown>)
        : undefined;

    const code = this.resolveCode(body);
    const errorResponse: ErrorResponse = {
      statusCode,
      message: this.resolveMessage(statusCode, body, exceptionBody),
      errors: this.resolveFieldErrors(body),
      timestamp: new Date().toISOString(),
      path: request.originalUrl ?? request.url,
      requestId: this.resolveRequestId(request, response),
      ...(code ? { code } : {}),
    };

    this.log(exception, errorResponse, originalStatus, request.method);

    response.status(statusCode).json(errorResponse);
  }

  private getOriginalStatus(exception: unknown): number {
    return exception instanceof HttpException
      ? exception.getStatus()
      : HttpStatus.INTERNAL_SERVER_ERROR;
  }

  private resolveMessage(
    statusCode: number,
    body: Record<string, unknown> | undefined,
    exceptionBody: unknown,
  ): string {
    if (statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
      return 'Internal server error';
    }
    if (typeof body?.message === 'string') return body.message;
    if (Array.isArray(body?.message)) return 'Validation failed';
    if (typeof exceptionBody === 'string') return exceptionBody;
    return 'Request failed';
  }

  private resolveFieldErrors(
    body: Record<string, unknown> | undefined,
  ): FieldError[] {
    const explicit = Array.isArray(body?.errors)
      ? body.errors.filter(isFieldError)
      : [];
    const fromPipe = Array.isArray(body?.message)
      ? body.message
          .filter(isPipeFieldError)
          .flatMap((item) =>
            item.messages.map((reason) => ({ field: item.field, reason })),
          )
      : [];
    return [...explicit, ...fromPipe];
  }

  private resolveCode(
    body: Record<string, unknown> | undefined,
  ): string | undefined {
    const code = body?.code;
    if (
      typeof code === 'string' &&
      code.length <= MAX_CODE_LENGTH &&
      ALLOWED_CODES.has(code)
    ) {
      return code;
    }
    return undefined;
  }

  private resolveRequestId(request: RequestWithId, response: Response): string {
    const candidates: unknown[] = [
      request.id,
      response.getHeader('X-Request-Id'),
      request.headers['x-request-id'],
    ];

    for (const candidate of candidates) {
      const value = Array.isArray(candidate) ? candidate[0] : candidate;
      if (value === undefined || value === null) continue;

      const id = String(value);
      if (
        id.length > 0 &&
        id.length <= MAX_REQUEST_ID_LENGTH &&
        REQUEST_ID_PATTERN.test(id)
      ) {
        return id;
      }
    }

    return UNKNOWN_REQUEST_ID;
  }

  private log(
    exception: unknown,
    errorResponse: ErrorResponse,
    originalStatus: number,
    method: string,
  ): void {
    const { statusCode, requestId, path } = errorResponse;

    if (statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        { err: exception, originalStatus, requestId, path, method },
        'Unexpected exception',
      );
      return;
    }

    this.logger.warn({ statusCode, requestId, path, method }, 'HTTP exception');
  }
}
