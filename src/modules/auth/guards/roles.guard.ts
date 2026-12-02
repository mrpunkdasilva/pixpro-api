import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { Role } from '../../users/enums/role.enum';
import { AuthUser } from '../strategies/jwt.strategy';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  // A metadata do método prevalece sobre a da classe via getAllAndOverride.
  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // Rota pública ou sem restrição explícita de papéis
    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest<{ user?: AuthUser }>();

    // Se o usuário não existir no request, o JwtAuthGuard deveria ter barrado com 401
    if (!user || !user.roles) {
      throw new ForbiddenException('Acesso negado: perfil sem permissão.');
    }

    const hasRole = user.roles.some((role) => requiredRoles.includes(role));
    if (!hasRole) {
      // Garante 403 explicitamente
      throw new ForbiddenException(
        'Acesso negado para o seu perfil de usuário.',
      );
    }

    return true;
  }
}
