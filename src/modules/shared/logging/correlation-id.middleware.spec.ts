import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { Writable } from 'node:stream';
import { createCorrelationIdMiddleware } from './correlation-id.middleware';
import { getCorrelationId } from './correlation-context';

function setup(observeHttp?: jest.Mock) {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(JSON.parse(String(chunk)));
      cb();
    },
  });
  const logger = pino(
    {
      mixin: () => {
        const correlationId = getCorrelationId();
        return correlationId ? { correlationId } : {};
      },
    },
    stream,
  );
  const app = express();
  app.use(
    createCorrelationIdMiddleware(
      () => logger,
      observeHttp
        ? () => ({ observeHttp: observeHttp as (...args: unknown[]) => void })
        : undefined,
    ),
  );
  app.get('/ping', (req, res) => {
    logger.info('inside handler');
    res.json({ id: getCorrelationId(), requestId: req.id });
  });
  return { app, lines };
}

describe('correlation id middleware', () => {
  it('generates an id when X-Request-Id is absent and returns it', async () => {
    const { app, lines } = setup();

    const res = await request(app).get('/ping');

    const id = res.headers['x-request-id'];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.id).toBe(id);
    expect(res.body.requestId).toBe(id);
    expect(lines.every((l) => l.correlationId === id)).toBe(true);
  });

  it('reuses the incoming X-Request-Id', async () => {
    const { app, lines } = setup();

    const res = await request(app)
      .get('/ping')
      .set('X-Request-Id', 'client-42');

    expect(res.headers['x-request-id']).toBe('client-42');
    expect(res.body.requestId).toBe('client-42');
    expect(lines.map((l) => l.correlationId)).toEqual([
      'client-42',
      'client-42',
    ]);
  });

  it('replaces an unsafe incoming id', async () => {
    const { app } = setup();

    const res = await request(app)
      .get('/ping')
      .set('X-Request-Id', 'bad id with spaces');

    expect(res.headers['x-request-id']).not.toBe('bad id with spaces');
  });

  it('logs method, path, status and duration exactly once per request', async () => {
    const { app, lines } = setup();

    await request(app).get('/ping?q=1').set('X-Request-Id', 'abc');

    const summary = lines.filter((l) => l.msg === 'request completed');
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      method: 'GET',
      path: '/ping',
      status: 200,
      correlationId: 'abc',
    });
    expect(typeof summary[0].durationMs).toBe('number');
  });

  it('observes normalized HTTP metrics', async () => {
    const observeHttp = jest.fn();
    const { app } = setup(observeHttp);

    await request(app).get('/ping?q=1').set('X-Request-Id', 'abc');

    expect(observeHttp).toHaveBeenCalledTimes(1);
    expect(observeHttp).toHaveBeenCalledWith(
      'GET',
      '/ping',
      200,
      expect.any(Number),
    );
  });

  it('keeps the response when the metrics observer fails', async () => {
    const observeHttp = jest.fn(() => {
      throw new Error('métricas indisponíveis');
    });
    const { app, lines } = setup(observeHttp);

    await request(app).get('/ping').set('X-Request-Id', 'abc').expect(200);

    expect(
      lines.some((line) => line.msg === 'Falha ao observar métricas HTTP'),
    ).toBe(true);
  });
});
