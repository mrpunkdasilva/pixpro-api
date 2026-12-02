import { ConfigService } from '@nestjs/config';
import WebSocket from 'ws';
import { WsConnectionRegistry } from './ws-connection-registry';
import { resolveWsSecurityConfig } from './ws-security.config';

function buildRegistry(overrides: Record<string, string> = {}) {
  const config = new ConfigService({
    NODE_ENV: 'development',
    CORS_ORIGIN: 'http://localhost:4200',
    ...overrides,
  });
  return new WsConnectionRegistry(resolveWsSecurityConfig(config));
}

describe('WsConnectionRegistry', () => {
  it('reserves and releases capacity per IP', () => {
    const registry = buildRegistry({ WS_CONNECTION_RATE_LIMIT: '100' });

    expect(registry.tryAcquire('10.0.0.1').ok).toBe(true);
    expect(registry.snapshot().activeConnections).toBe(1);
    expect(registry.snapshot().activeByIp['10.0.0.1']).toBe(1);

    registry.release('10.0.0.1');
    expect(registry.snapshot().activeConnections).toBe(0);
    expect(registry.snapshot().activeByIp['10.0.0.1']).toBeUndefined();
  });

  it('rejects when the global limit is reached', () => {
    const registry = buildRegistry({
      WS_MAX_CONNECTIONS: '1',
      WS_CONNECTION_RATE_LIMIT: '100',
    });

    expect(registry.tryAcquire('10.0.0.1').ok).toBe(true);
    const result = registry.tryAcquire('10.0.0.2');
    expect(result).toMatchObject({ ok: false, status: 503 });
  });

  it('rejects when the per-IP limit is reached', () => {
    const registry = buildRegistry({
      WS_MAX_CONNECTIONS_PER_IP: '1',
      WS_CONNECTION_RATE_LIMIT: '100',
    });

    expect(registry.tryAcquire('10.0.0.1').ok).toBe(true);
    const result = registry.tryAcquire('10.0.0.1');
    expect(result).toMatchObject({ ok: false, status: 429 });
  });

  it('rejects attempts beyond the rate limit window', () => {
    const registry = buildRegistry({
      WS_CONNECTION_RATE_LIMIT: '2',
      WS_CONNECTION_RATE_WINDOW_MS: '60000',
    });

    expect(registry.tryAcquire('10.0.0.1').ok).toBe(true);
    expect(registry.tryAcquire('10.0.0.1').ok).toBe(true);
    const result = registry.tryAcquire('10.0.0.1');
    expect(result).toMatchObject({
      ok: false,
      status: 429,
      reason: 'connection_rate_limited',
    });
  });

  it('reset clears all counters', () => {
    const registry = buildRegistry({ WS_CONNECTION_RATE_LIMIT: '100' });
    registry.tryAcquire('10.0.0.1');
    registry.reset();
    expect(registry.snapshot()).toEqual({
      activeConnections: 0,
      activeByIp: {},
    });
  });

  it('entrega frames somente para as conexões do dono', () => {
    const registry = buildRegistry({ WS_CONNECTION_RATE_LIMIT: '100' });
    const ownerSocket = {
      readyState: WebSocket.OPEN,
      send: jest.fn(),
    } as unknown as WebSocket;
    const otherSocket = {
      readyState: WebSocket.OPEN,
      send: jest.fn(),
    } as unknown as WebSocket;

    registry.join('owner-1', ownerSocket);
    registry.join('owner-2', otherSocket);

    expect(registry.sendToUser('owner-1', { type: 'processing.started' })).toBe(
      1,
    );
    expect(ownerSocket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: 'processing.started' }),
    );
    expect(otherSocket.send).not.toHaveBeenCalled();
    expect(registry.sendToUser('unknown', {})).toBe(0);

    registry.leave('owner-1', ownerSocket);
    expect(registry.sendToUser('owner-1', {})).toBe(0);
  });
});
