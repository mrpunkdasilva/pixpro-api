import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthUser } from '../strategies/jwt.strategy';

// Injeta o usuário autenticado (req.user, preenchido pela JwtStrategy).
// Só faz sentido em rotas protegidas por AuthGuard('jwt').
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser =>
    ctx.switchToHttp().getRequest<Request & { user: AuthUser }>().user,
);
