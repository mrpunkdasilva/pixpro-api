import { redactAuditMetadata } from './audit-redaction';

describe('redactAuditMetadata', () => {
  it('redacts sensitive keys recursively', () => {
    const result = redactAuditMetadata({
      from: 'USER',
      token: 'plain-token',
      nested: {
        refreshToken: 'refresh',
        passwordHash: 'hash',
        safe: 'value',
      },
    }) as Record<string, unknown>;

    expect(result).toEqual({
      from: 'USER',
      token: '[REDACTED]',
      nested: {
        refreshToken: '[REDACTED]',
        passwordHash: '[REDACTED]',
        safe: 'value',
      },
    });
  });

  it('redacts token-shaped values and bearer strings', () => {
    const result = redactAuditMetadata({
      note: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature',
      jwt: 'eyJhbGciOiJIUzI1NiJ9.payload.signature',
      query: 'password=secret123',
    }) as Record<string, unknown>;

    expect(result).toEqual({
      note: '[REDACTED]',
      jwt: '[REDACTED]',
      query: '[REDACTED]',
    });
  });

  it('limits large payloads and circular structures', () => {
    const circular: Record<string, unknown> = { safe: 'value' };
    circular.self = circular;
    const large = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`key${index}`, index]),
    );

    const result = redactAuditMetadata({ circular, large }) as Record<
      string,
      Record<string, unknown>
    >;

    expect(result.circular.self).toBe('[TRUNCATED]');
    expect(Object.keys(result.large)).toHaveLength(31);
    expect(result.large.__truncated__).toBe('[TRUNCATED]');
  });
});
