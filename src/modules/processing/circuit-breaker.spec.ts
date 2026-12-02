import { CircuitBreaker, CircuitOpenError } from './circuit-breaker';

describe('CircuitBreaker', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('opens after the configured consecutive failures', async () => {
    const breaker = new CircuitBreaker({ failureThreshold: 2 });
    const failure = () => Promise.reject(new Error('provider unavailable'));

    await expect(breaker.execute(failure)).rejects.toThrow(
      'provider unavailable',
    );
    expect(breaker.getState()).toBe('closed');

    await expect(breaker.execute(failure)).rejects.toThrow(
      'provider unavailable',
    );
    expect(breaker.getState()).toBe('open');
    await expect(breaker.execute(jest.fn())).rejects.toBeInstanceOf(
      CircuitOpenError,
    );
  });

  it('allows one half-open probe and closes after success', async () => {
    jest.useFakeTimers();
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      resetTimeoutMs: 1000,
    });
    await expect(
      breaker.execute(() => Promise.reject(new Error('offline'))),
    ).rejects.toThrow();

    jest.advanceTimersByTime(1000);
    expect(breaker.getState()).toBe('half-open');
    await expect(breaker.execute(async () => 'recovered')).resolves.toBe(
      'recovered',
    );
    expect(breaker.getState()).toBe('closed');
  });

  it('reopens after a failed half-open probe', async () => {
    jest.useFakeTimers();
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      resetTimeoutMs: 1000,
    });
    await expect(
      breaker.execute(() => Promise.reject(new Error('offline'))),
    ).rejects.toThrow();

    jest.advanceTimersByTime(1000);
    await expect(
      breaker.execute(() => Promise.reject(new Error('still offline'))),
    ).rejects.toThrow();
    expect(breaker.getState()).toBe('open');
  });

  it('rejects concurrent probes while a half-open check is in flight', async () => {
    jest.useFakeTimers();
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      resetTimeoutMs: 1000,
    });
    await expect(
      breaker.execute(() => Promise.reject(new Error('offline'))),
    ).rejects.toThrow();

    jest.advanceTimersByTime(1000);
    let finishProbe!: (value: string) => void;
    const probe = breaker.execute(
      () => new Promise<string>((resolve) => (finishProbe = resolve)),
    );

    await expect(
      breaker.execute(async () => 'second probe'),
    ).rejects.toBeInstanceOf(CircuitOpenError);

    finishProbe('recovered');
    await expect(probe).resolves.toBe('recovered');
    expect(breaker.getState()).toBe('closed');
  });
});
