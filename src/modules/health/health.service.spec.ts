import { PinoLogger } from 'nestjs-pino';
import { HealthService } from './health.service';
import { DependencyChecker } from './health.types';

const TIMEOUT_MS = 50;

type Behaviour = 'up' | 'down' | 'slow';

function checker(name: string, behaviour: Behaviour): DependencyChecker {
  return {
    name,
    check: jest.fn(() => {
      if (behaviour === 'up') return Promise.resolve();
      if (behaviour === 'down') {
        return Promise.reject(
          new Error('connect ECONNREFUSED redis://user:s3cret@10.0.0.5:6379'),
        );
      }
      return new Promise<void>(() => undefined); // nunca resolve
    }),
  };
}

function build(states: Record<string, Behaviour>) {
  const logger = {
    setContext: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  };
  const checkers = Object.entries(states).map(([name, state]) =>
    checker(name, state),
  );
  const service = new HealthService(
    checkers,
    TIMEOUT_MS,
    logger as unknown as PinoLogger,
  );
  return { service, logger, checkers };
}

const ALL_UP = { mongodb: 'up', redis: 'up', kafka: 'up' } as const;

describe('HealthService', () => {
  describe('live', () => {
    it('reports the process as up without consulting any dependency', () => {
      const { service, checkers } = build(ALL_UP);

      const report = service.live();

      expect(report.status).toBe('ok');
      expect(report.checks).toEqual({ api: 'up' });
      checkers.forEach((c) => expect(c.check).not.toHaveBeenCalled());
    });
  });

  describe('ready', () => {
    it('returns ok with every dependency up', async () => {
      const { service } = build(ALL_UP);

      const report = await service.ready();

      expect(report.status).toBe('ok');
      expect(report.checks).toEqual({
        api: 'up',
        mongodb: 'up',
        redis: 'up',
        kafka: 'up',
      });
      expect(new Date(report.timestamp).toISOString()).toBe(report.timestamp);
    });

    it.each(['mongodb', 'redis', 'kafka'])(
      'returns error when only %s is down and still reports the others',
      async (down) => {
        const { service } = build({ ...ALL_UP, [down]: 'down' });

        const report = await service.ready();

        expect(report.status).toBe('error');
        for (const name of ['mongodb', 'redis', 'kafka']) {
          expect(report.checks[name]).toBe(name === down ? 'down' : 'up');
        }
        expect(report.checks.api).toBe('up');
      },
    );

    it('marks a slow dependency as down once its own timeout fires', async () => {
      const { service, logger } = build({ ...ALL_UP, redis: 'slow' });

      const report = await service.ready();

      expect(report.status).toBe('error');
      expect(report.checks).toEqual({
        api: 'up',
        mongodb: 'up',
        redis: 'down',
        kafka: 'up',
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ dependency: 'redis', reason: 'timeout' }),
        'health check failed',
      );
    });

    it('runs the checks in parallel: slow dependencies do not add up', async () => {
      const { service } = build({
        mongodb: 'slow',
        redis: 'slow',
        kafka: 'slow',
      });

      const started = Date.now();
      const report = await service.ready();
      const elapsed = Date.now() - started;

      expect(report.status).toBe('error');
      // Em série seriam ~3 x TIMEOUT_MS.
      expect(elapsed).toBeLessThan(TIMEOUT_MS * 2.5);
    });

    it('logs the failure with the dependency name but never returns the detail', async () => {
      const { service, logger } = build({ ...ALL_UP, redis: 'down' });

      const report = await service.ready();

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ dependency: 'redis' }),
        'health check failed',
      );
      const [child] = logger.error.mock.calls[0];
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          traceId: child.traceId,
          spanId: child.parentSpanId,
          outcome: 'down',
        }),
        'readiness completed',
      );
      expect(JSON.stringify(child)).not.toContain('s3cret');
      expect(await service.metrics.metrics()).toContain(
        'health_dependency_check_duration_seconds_count{dependency="redis",outcome="down"} 1',
      );
      const body = JSON.stringify(report);
      expect(body).not.toMatch(/s3cret|10\.0\.0\.5|ECONNREFUSED|redis:\/\//);
    });

    it.each([
      [{ message: '', code: 'ECONNREFUSED' }, 'connection_refused'],
      [new AggregateError([{ code: 'ECONNREFUSED' }]), 'connection_refused'],
      [{}, 'check_failed'],
    ])(
      'logs a usable reason for an error shaped like %j',
      async (error, reason) => {
        const { service, logger, checkers } = build({ redis: 'up' });
        (checkers[0].check as jest.Mock).mockRejectedValue(error);

        await service.ready();

        expect(logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ reason }),
          'health check failed',
        );
      },
    );

    it('does not log anything when every dependency is up', async () => {
      const { service, logger } = build(ALL_UP);

      await service.ready();

      expect(logger.error).not.toHaveBeenCalled();
    });
  });
});
