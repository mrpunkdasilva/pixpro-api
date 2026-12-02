import { Writable } from 'node:stream';
import pino from 'pino';
import { requestContext } from './correlation-context';
import { buildPinoOptions, REDACT_CENSOR } from './logger.config';

function createLogger() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(JSON.parse(String(chunk)));
      cb();
    },
  });
  const options = {
    ...(buildPinoOptions({
      nodeEnv: 'test',
      level: 'info',
      pretty: false,
    }) as Record<string, unknown>),
  };
  delete options.transport;
  delete options.autoLogging;
  return { logger: pino(options, stream), lines };
}

describe('logger config', () => {
  it.each([
    'password',
    'currentPassword',
    'newPassword',
    'passwordHash',
    'token',
    'refreshToken',
    'secret',
    'authorization',
  ])('redacts %s at any common depth', (field) => {
    const { logger, lines } = createLogger();

    logger.info(
      {
        [field]: 'plain',
        body: { [field]: 'plain' },
        a: { b: { [field]: 'plain' } },
      },
      'x',
    );

    const line = JSON.stringify(lines[0]);
    expect(line).not.toContain('plain');
    expect(lines[0][field]).toBe(REDACT_CENSOR);
    expect((lines[0].body as Record<string, unknown>)[field]).toBe(
      REDACT_CENSOR,
    );
  });

  it('redacts the authorization request header', () => {
    const { logger, lines } = createLogger();

    logger.info({ req: { headers: { authorization: 'Bearer abc' } } }, 'x');

    expect(JSON.stringify(lines[0])).not.toContain('Bearer abc');
  });

  it('adds the correlation id to every line inside a request context', () => {
    const { logger, lines } = createLogger();

    requestContext.run({ correlationId: 'abc-123' }, () => {
      logger.info('one');
      logger.warn('two');
    });
    logger.info('outside');

    expect(lines[0].correlationId).toBe('abc-123');
    expect(lines[1].correlationId).toBe('abc-123');
    expect(lines[2].correlationId).toBeUndefined();
  });
});
