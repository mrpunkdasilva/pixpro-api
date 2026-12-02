import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UsersService } from '../users/users.service';
import { WsAuthService, extractToken } from './ws-auth.service';
import { resolveWsSecurityConfig } from './ws-security.config';

const JWT_SECRET = 'test-secret-key-min-32-characters-long';

function buildAuth(options: {
  requireAuth?: boolean;
  users?: { getTokenVersion: jest.Mock };
}) {
  const config = new ConfigService({
    NODE_ENV: 'development',
    CORS_ORIGIN: 'http://localhost:4200',
    WS_REQUIRE_AUTH: options.requireAuth ? 'true' : 'false',
  });
  const jwt = new JwtService({ secret: JWT_SECRET });
  const auth = new WsAuthService(
    jwt,
    resolveWsSecurityConfig(config),
    options.users as unknown as UsersService | undefined,
  );
  return { auth, jwt };
}

describe('extractToken', () => {
  it('returns null without a header', () => {
    expect(extractToken(undefined)).toBeNull();
  });

  it('returns null when the bearer scheme is missing', () => {
    expect(extractToken('only-one')).toBeNull();
    expect(extractToken('other, token')).toBeNull();
  });

  it('extracts the token after the bearer scheme', () => {
    expect(extractToken('bearer, abc.def.ghi')).toBe('abc.def.ghi');
    expect(extractToken('Bearer, abc.def.ghi')).toBe('abc.def.ghi');
  });
});

describe('WsAuthService', () => {
  it('accepts anonymous clients when authentication is optional', async () => {
    const { auth } = buildAuth({ requireAuth: false });
    await expect(auth.authenticate(undefined)).resolves.toEqual({ ok: true });
  });

  it('rejects anonymous clients when authentication is required', async () => {
    const { auth } = buildAuth({ requireAuth: true });
    await expect(auth.authenticate(undefined)).resolves.toEqual({
      ok: false,
      reason: 'missing_token',
    });
  });

  it('rejects malformed tokens', async () => {
    const { auth } = buildAuth({ requireAuth: true });
    await expect(auth.authenticate('bearer, not-a-jwt')).resolves.toEqual({
      ok: false,
      reason: 'invalid_token',
    });
  });

  it('accepts a valid token and exposes the user', async () => {
    const { auth, jwt } = buildAuth({ requireAuth: true });
    const token = jwt.sign({
      sub: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
      tokenVersion: 0,
    });

    await expect(auth.authenticate(`bearer, ${token}`)).resolves.toEqual({
      ok: true,
      user: {
        id: 'user-1',
        email: 'user@example.com',
        roles: ['user'],
        tokenVersion: 0,
      },
    });
  });

  it('rejects tokens with missing claims', async () => {
    const { auth, jwt } = buildAuth({ requireAuth: true });
    const token = jwt.sign({ sub: 'user-1' });
    await expect(auth.authenticate(`bearer, ${token}`)).resolves.toEqual({
      ok: false,
      reason: 'invalid_token_claims',
    });
  });

  it('rejects revoked tokens', async () => {
    const users = { getTokenVersion: jest.fn().mockResolvedValue(3) };
    const { auth, jwt } = buildAuth({ requireAuth: true, users });
    const token = jwt.sign({
      sub: 'user-1',
      email: 'user@example.com',
      roles: ['user'],
      tokenVersion: 0,
    });

    await expect(auth.authenticate(`bearer, ${token}`)).resolves.toEqual({
      ok: false,
      reason: 'token_revoked',
    });
  });
});
