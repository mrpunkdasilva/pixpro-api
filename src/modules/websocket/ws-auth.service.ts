import { Inject, Injectable, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { JwtPayload } from '../auth/strategies/jwt.strategy';
import { Role } from '../users/enums/role.enum';
import { UsersService } from '../users/users.service';
import { WS_SECURITY_CONFIG, WsSecurityConfig } from './ws-security.config';

export interface WsAuthUser {
  id: string;
  email: string;
  roles: Role[];
  tokenVersion: number;
}

export type WsAuthResult =
  { ok: true; user?: WsAuthUser } | { ok: false; reason: string };

const BEARER_PROTOCOL = 'bearer';

/**
 * Extrai o token JWT do cabeçalho Sec-WebSocket-Protocol no formato
 * `bearer, <jwt>`. Navegadores não permitem cabeçalhos Authorization no
 * handshake, então o subprotocolo é usado para transportar o token sem
 * expô-lo na URL.
 */
export function extractToken(
  protocolHeader: string | undefined,
): string | null {
  if (!protocolHeader) return null;
  const parts = protocolHeader
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  if (parts[0].toLowerCase() !== BEARER_PROTOCOL) return null;
  return parts[1];
}

/**
 * Autentica o cliente no handshake do WSS reutilizando a mesma assinatura e o
 * mesmo controle de revogação (tokenVersion) da API REST.
 */
@Injectable()
export class WsAuthService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(WS_SECURITY_CONFIG) private readonly config: WsSecurityConfig,
    @Optional() private readonly users?: UsersService,
  ) {}

  async authenticate(
    protocolHeader: string | undefined,
  ): Promise<WsAuthResult> {
    const token = extractToken(protocolHeader);

    if (!token) {
      // Sem token: só é aceitável quando a autenticação não é obrigatória.
      return this.config.requireAuth
        ? { ok: false, reason: 'missing_token' }
        : { ok: true };
    }

    let payload: Partial<JwtPayload>;
    try {
      payload = await this.jwt.verifyAsync<Partial<JwtPayload>>(token, {
        algorithms: ['HS256'],
      });
    } catch {
      return { ok: false, reason: 'invalid_token' };
    }

    if (
      !payload.sub ||
      !payload.email ||
      !Array.isArray(payload.roles) ||
      typeof payload.tokenVersion !== 'number'
    ) {
      return { ok: false, reason: 'invalid_token_claims' };
    }

    // Verifica a revogação quando o serviço de usuários está disponível.
    if (this.users) {
      const currentVersion = await this.users.getTokenVersion(payload.sub);
      if (currentVersion === null || currentVersion !== payload.tokenVersion) {
        return { ok: false, reason: 'token_revoked' };
      }
    }

    return {
      ok: true,
      user: {
        id: payload.sub,
        email: payload.email,
        roles: payload.roles,
        tokenVersion: payload.tokenVersion,
      },
    };
  }
}
