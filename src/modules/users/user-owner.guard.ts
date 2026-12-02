import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { Role } from './enums/role.enum';

@Injectable()
export class UserOwnerGuard implements CanActivate {
  /** Autoriza admins e impede que usuários consultem ou alterem a conta alheia. */
  canActivate(context: ExecutionContext): boolean {
    const { user, params } = context
      .switchToHttp()
      .getRequest<Request<{ id: string }> & { user: AuthUser }>();
    if (
      user.roles.includes(Role.ADMIN) ||
      user.id === params.id.toLowerCase()
    ) {
      return true;
    }
    throw new ForbiddenException(
      'Você não tem permissão para acessar este usuário.',
    );
  }
}
