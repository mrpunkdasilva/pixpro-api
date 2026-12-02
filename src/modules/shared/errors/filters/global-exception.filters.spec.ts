import {
  ArgumentsHost,
  BadRequestException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { PinoLogger } from 'nestjs-pino';
import type { ErrorResponse } from '../interfaces/error-response.interface';
import { GlobalExceptionFilter } from './global-exception.filter';

type MockRequest = {
  id?: string | number;
  method: string;
  originalUrl?: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
};

describe('GlobalExceptionFilter', () => {
  let filter: GlobalExceptionFilter;
  let logger: { error: jest.Mock; warn: jest.Mock };
  let response: {
    status: jest.Mock;
    json: jest.Mock;
    getHeader: jest.Mock;
  };
  let request: MockRequest;
  let host: ArgumentsHost;

  const FIXED_DATE = new Date('2025-01-15T10:30:00.000Z');

  const lastPayload = (): ErrorResponse =>
    response.json.mock.calls[0][0] as ErrorResponse;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(FIXED_DATE);

    logger = {
      error: jest.fn(),
      warn: jest.fn(),
    };

    response = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      getHeader: jest.fn().mockReturnValue(undefined),
    };

    request = {
      id: 'req-123',
      method: 'GET',
      originalUrl: '/users/1',
      url: '/users/1',
      headers: {},
    };

    host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ArgumentsHost;

    filter = new GlobalExceptionFilter(logger as unknown as PinoLogger);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  describe('status code', () => {
    it.each([
      [HttpStatus.BAD_REQUEST],
      [HttpStatus.UNAUTHORIZED],
      [HttpStatus.FORBIDDEN],
      [HttpStatus.NOT_FOUND],
      [HttpStatus.METHOD_NOT_ALLOWED],
      [HttpStatus.CONFLICT],
      [HttpStatus.PAYLOAD_TOO_LARGE],
      [HttpStatus.UNSUPPORTED_MEDIA_TYPE],
      [HttpStatus.UNPROCESSABLE_ENTITY],
      [HttpStatus.TOO_MANY_REQUESTS],
      [HttpStatus.INTERNAL_SERVER_ERROR],
      [HttpStatus.SERVICE_UNAVAILABLE],
    ])('should keep allowed status %i', (status) => {
      filter.catch(new HttpException('msg', status), host);

      expect(response.status).toHaveBeenCalledWith(status);
      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: status }),
      );
    });

    it.each([
      [HttpStatus.BAD_GATEWAY],
      [HttpStatus.GATEWAY_TIMEOUT],
      [HttpStatus.I_AM_A_TEAPOT],
    ])('should convert disallowed status %i to 500', (status) => {
      filter.catch(new HttpException('whatever', status), host);

      expect(response.status).toHaveBeenCalledWith(500);
      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 500,
          message: 'Internal server error',
        }),
      );
    });

    it('should return 500 for non-HttpException errors', () => {
      filter.catch(new Error('unexpected'), host);

      expect(response.status).toHaveBeenCalledWith(500);
      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 500,
          message: 'Internal server error',
        }),
      );
    });

    it.each([['string error'], [null], [undefined], [42], [{ foo: 'bar' }]])(
      'should return 500 for non-Error thrown value (%p)',
      (thrown) => {
        filter.catch(thrown, host);

        expect(response.status).toHaveBeenCalledWith(500);
      },
    );
  });

  describe('message', () => {
    it('should hide the original message on 500 (HttpException)', () => {
      filter.catch(
        new HttpException('sensitive detail', HttpStatus.INTERNAL_SERVER_ERROR),
        host,
      );

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Internal server error' }),
      );
    });

    it('should hide the original message when a disallowed status becomes 500', () => {
      filter.catch(
        new HttpException('upstream secret', HttpStatus.BAD_GATEWAY),
        host,
      );

      const payload = lastPayload();
      expect(payload.message).toBe('Internal server error');
      expect(JSON.stringify(payload)).not.toContain('upstream secret');
    });

    it('should hide the original message on unexpected errors', () => {
      filter.catch(new Error('db password is 1234'), host);

      const payload = lastPayload();
      expect(payload.message).toBe('Internal server error');
      expect(JSON.stringify(payload)).not.toContain('db password');
    });

    it('should use body.message when it is a string', () => {
      filter.catch(new NotFoundException('User not found'), host);

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'User not found' }),
      );
    });

    it('should keep the message of newly allowed statuses (413)', () => {
      filter.catch(
        new HttpException('Payload too large', HttpStatus.PAYLOAD_TOO_LARGE),
        host,
      );

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 413,
          message: 'Payload too large',
        }),
      );
    });

    it('should return "Validation failed" when body.message is an array', () => {
      filter.catch(
        new BadRequestException(['name must be a string', 'age must be int']),
        host,
      );

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Validation failed' }),
      );
    });

    it('should include the per-field errors of a validation 400 in errors', () => {
      filter.catch(
        new BadRequestException({
          statusCode: 400,
          error: 'Bad Request',
          message: [
            {
              field: 'email',
              messages: ['email inválido', 'email obrigatório'],
            },
            { field: 'name', messages: ['name obrigatório'] },
            'item solto ignorado',
            { field: 'sem-messages' },
          ],
        }),
        host,
      );

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({
          statusCode: 400,
          message: 'Validation failed',
          errors: [
            { field: 'email', reason: 'email inválido' },
            { field: 'email', reason: 'email obrigatório' },
            { field: 'name', reason: 'name obrigatório' },
          ],
        }),
      );
    });

    it('should use the exception response when it is a plain string', () => {
      const exception = new HttpException('plain string', HttpStatus.CONFLICT);
      jest.spyOn(exception, 'getResponse').mockReturnValue('plain string');

      filter.catch(exception, host);

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'plain string' }),
      );
    });

    it('should fallback to "Request failed" when no message is available', () => {
      filter.catch(
        new HttpException({ foo: 'bar' }, HttpStatus.BAD_REQUEST),
        host,
      );

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Request failed' }),
      );
    });

    it('should fallback to "Request failed" when body.message is neither string nor array', () => {
      filter.catch(
        new HttpException({ message: 123 }, HttpStatus.BAD_REQUEST),
        host,
      );

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Request failed' }),
      );
    });
  });

  describe('errors (field errors)', () => {
    it('should return an empty array when there are no errors', () => {
      filter.catch(new NotFoundException('nope'), host);

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ errors: [] }),
      );
    });

    it('should forward valid field errors', () => {
      const errors = [
        { field: 'email', reason: 'must be an email' },
        { field: 'name', reason: 'must not be empty' },
      ];

      filter.catch(
        new UnprocessableEntityException({
          message: 'Validation failed',
          errors,
        }),
        host,
      );

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ errors }),
      );
    });

    it('should filter out invalid field error items', () => {
      const valid = { field: 'email', reason: 'invalid' };

      filter.catch(
        new UnprocessableEntityException({
          message: 'Validation failed',
          errors: [
            valid,
            null,
            'string',
            42,
            { field: 'only-field' },
            { reason: 'only-reason' },
            { field: 123, reason: 'wrong field type' },
            { field: 'wrong reason type', reason: 456 },
          ],
        }),
        host,
      );

      expect(lastPayload().errors).toEqual([valid]);
    });

    it('should return an empty array when body.errors is not an array', () => {
      filter.catch(
        new UnprocessableEntityException({
          message: 'Validation failed',
          errors: 'not-an-array',
        }),
        host,
      );

      expect(response.json).toHaveBeenCalledWith(
        expect.objectContaining({ errors: [] }),
      );
    });
  });

  describe('requestId', () => {
    it('should prefer request.id', () => {
      request.id = 'from-request-id';
      response.getHeader.mockReturnValue('from-response-header');
      request.headers['x-request-id'] = 'from-request-header';

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('from-request-id');
    });

    it('should convert a numeric request.id to string', () => {
      request.id = 987;

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('987');
    });

    it('should fallback to the X-Request-Id response header', () => {
      request.id = undefined;
      response.getHeader.mockReturnValue('from-response-header');
      request.headers['x-request-id'] = 'from-request-header';

      filter.catch(new NotFoundException(), host);

      expect(response.getHeader).toHaveBeenCalledWith('X-Request-Id');
      expect(lastPayload().requestId).toBe('from-response-header');
    });

    it('should fallback to the x-request-id request header', () => {
      request.id = undefined;
      response.getHeader.mockReturnValue(undefined);
      request.headers['x-request-id'] = 'from-request-header';

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('from-request-header');
    });

    it('should use "unknown" when no request id is available', () => {
      request.id = undefined;
      response.getHeader.mockReturnValue(undefined);
      request.headers = {};

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('unknown');
    });

    it('should use the first item when the request header is an array', () => {
      request.id = undefined;
      request.headers['x-request-id'] = ['abc', 'def'];

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('abc');
    });

    it('should use the first item when the response header is an array', () => {
      request.id = undefined;
      response.getHeader.mockReturnValue(['first', 'second']);

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('first');
    });

    it('should skip empty string ids', () => {
      request.id = '';
      response.getHeader.mockReturnValue('from-response-header');

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('from-response-header');
    });

    it('should accept ids with exactly 128 characters', () => {
      const id = 'a'.repeat(128);
      request.id = id;

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe(id);
    });

    it('should reject ids longer than 128 characters and use the next candidate', () => {
      request.id = 'a'.repeat(129);
      response.getHeader.mockReturnValue('valid-id');

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('valid-id');
    });

    it.each([
      ['with spaces', 'has space'],
      ['with html', '<script>alert(1)</script>'],
      ['with line break', 'abc\ndef'],
      ['with CRLF injection', 'abc\r\nSet-Cookie: x=1'],
      ['with slash', 'a/b'],
    ])('should reject ids %s', (_label, invalidId) => {
      request.id = undefined;
      request.headers['x-request-id'] = invalidId;

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('unknown');
    });

    it.each([
      ['uuid', '550e8400-e29b-41d4-a716-446655440000'],
      ['with dots', 'req.123.abc'],
      ['with colons', 'trace:123:abc'],
      ['with underscores', 'req_123'],
    ])('should accept valid ids %s', (_label, validId) => {
      request.id = undefined;
      request.headers['x-request-id'] = validId;

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe(validId);
    });

    it('should return "unknown" when every candidate is invalid', () => {
      request.id = 'bad id';
      response.getHeader.mockReturnValue('<bad>');
      request.headers['x-request-id'] = 'a'.repeat(200);

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().requestId).toBe('unknown');
    });
  });

  describe('path and timestamp', () => {
    it('should use request.originalUrl as path', () => {
      request.originalUrl = '/original?x=1';
      request.url = '/other';

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().path).toBe('/original?x=1');
    });

    it('should fallback to request.url when originalUrl is undefined', () => {
      request.originalUrl = undefined;
      request.url = '/fallback';

      filter.catch(new NotFoundException(), host);

      expect(lastPayload().path).toBe('/fallback');
    });

    it('should set an ISO timestamp', () => {
      filter.catch(new NotFoundException(), host);

      expect(lastPayload().timestamp).toBe(FIXED_DATE.toISOString());
    });
  });

  describe('code', () => {
    it.each(['invalid_password', 'invalid_current_password', 'email_taken'])(
      'should include the allowlisted code %s',
      (code) => {
        filter.catch(
          new HttpException({ message: 'erro', code }, HttpStatus.UNAUTHORIZED),
          host,
        );

        expect(lastPayload().code).toBe(code);
      },
    );

    it.each(['internal_error', 'invalid_password\n', 'a'.repeat(65)])(
      'should omit the unsafe code %p',
      (code) => {
        filter.catch(
          new HttpException({ message: 'erro', code }, HttpStatus.UNAUTHORIZED),
          host,
        );

        expect(lastPayload().code).toBeUndefined();
      },
    );

    it('should omit code when the exception has none', () => {
      filter.catch(new NotFoundException(), host);

      expect(lastPayload().code).toBeUndefined();
      expect(response.json).toHaveBeenCalledWith({
        statusCode: 404,
        message: 'Not Found',
        errors: [],
        timestamp: FIXED_DATE.toISOString(),
        path: '/users/1',
        requestId: 'req-123',
      });
    });

    it('should ignore a non-string code', () => {
      filter.catch(
        new HttpException({ message: 'erro', code: 42 }, HttpStatus.CONFLICT),
        host,
      );

      expect(lastPayload().code).toBeUndefined();
    });
  });

  describe('logging', () => {
    it('should log with error level on unexpected errors (originalStatus 500)', () => {
      const error = new Error('boom');
      request.method = 'POST';

      filter.catch(error, host);

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        {
          err: error,
          originalStatus: 500,
          requestId: 'req-123',
          path: '/users/1',
          method: 'POST',
        },
        'Unexpected exception',
      );
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('should log with error level on an HttpException 500', () => {
      filter.catch(
        new HttpException('boom', HttpStatus.INTERNAL_SERVER_ERROR),
        host,
      );

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ originalStatus: 500 }),
        'Unexpected exception',
      );
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('should log the original status when a disallowed status is converted to 500', () => {
      const exception = new HttpException(
        'bad gateway',
        HttpStatus.BAD_GATEWAY,
      );

      filter.catch(exception, host);

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          err: exception,
          originalStatus: 502,
        }),
        'Unexpected exception',
      );
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('should log with warn level on non-500 statuses', () => {
      request.method = 'DELETE';

      filter.catch(new NotFoundException('nope'), host);

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        {
          statusCode: 404,
          requestId: 'req-123',
          path: '/users/1',
          method: 'DELETE',
        },
        'HTTP exception',
      );
      expect(logger.error).not.toHaveBeenCalled();
    });

    it.each([
      [HttpStatus.METHOD_NOT_ALLOWED],
      [HttpStatus.PAYLOAD_TOO_LARGE],
      [HttpStatus.UNSUPPORTED_MEDIA_TYPE],
      [HttpStatus.SERVICE_UNAVAILABLE],
    ])('should log with warn level on newly allowed status %i', (status) => {
      filter.catch(new HttpException('msg', status), host);

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: status }),
        'HTTP exception',
      );
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('should log the sanitized requestId', () => {
      request.id = undefined;
      request.headers['x-request-id'] = '<script>';

      filter.catch(new NotFoundException(), host);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'unknown' }),
        'HTTP exception',
      );
    });
  });

  describe('response', () => {
    it('should call status() and then json() with the full error response', () => {
      filter.catch(new NotFoundException('User not found'), host);

      expect(response.status).toHaveBeenCalledWith(404);
      expect(response.json).toHaveBeenCalledWith({
        statusCode: 404,
        message: 'User not found',
        errors: [],
        timestamp: FIXED_DATE.toISOString(),
        path: '/users/1',
        requestId: 'req-123',
      });

      const statusOrder = response.status.mock.invocationCallOrder[0];
      const jsonOrder = response.json.mock.invocationCallOrder[0];
      expect(statusOrder).toBeLessThan(jsonOrder);
    });
  });
});
