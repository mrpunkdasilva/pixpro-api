import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Role } from '../../users/enums/role.enum';
import { UsersService } from '../../users/users.service';
export interface JwtPayload {
  sub: string;
  email: string;
  roles: Role[];
  tokenVersion: number;
}

// Usuário autenticado que a strategy coloca em req.user.
export interface AuthUser {
  id: string;
  email: string;
  roles: Role[];
  tokenVersion: number;
}

// Registrada no Passport como 'jwt' para uso pelo JwtAuthGuard.
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly userService: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
      algorithms: ['HS256'],
    });
  }

  // Assinatura e expiração já foram verificadas; aqui só se garante que os
  // claims esperados existem.
  async validate(payload: Partial<JwtPayload>): Promise<AuthUser> {
    if (
      !payload.sub ||
      !payload.email ||
      !Array.isArray(payload.roles) ||
      typeof payload.tokenVersion !== 'number'
    ) {
      throw new UnauthorizedException('Token de acesso ausente ou inválido.');
    }

    // Valida tokenVersion no banco para invalidar tokens emitidos antes da mudança de role
    const currentVersion = await this.userService.getTokenVersion(payload.sub);
    if (currentVersion === null || currentVersion !== payload.tokenVersion) {
      throw new UnauthorizedException(
        'Token invalidado por alteração de perfil.',
      );
    }
    return {
      id: payload.sub,
      email: payload.email,
      roles: payload.roles,
      tokenVersion: payload.tokenVersion,
    };
  }
}
