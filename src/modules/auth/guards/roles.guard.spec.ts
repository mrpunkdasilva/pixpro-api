import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { RolesGuard } from './roles.guard';
import { Role } from '../../users/enums/role.enum';
import type { AuthUser } from '../strategies/jwt.strategy';

type RequestWithOptionalUser = Request & {
  user?: AuthUser;
};

describe('RolesGuard', () => {
  let guard: RolesGuard;
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
    guard = new RolesGuard(reflector);
  });

  const createMockContext = (user?: AuthUser): ExecutionContext => {
    const mockRequest: Partial<RequestWithOptionalUser> = { user };

    return {
      getHandler: jest.fn(),
      getClass: jest.fn(),
      getArgs: jest.fn(),
      getArgByIndex: jest.fn(),
      switchToRpc: jest.fn(),
      switchToWs: jest.fn(),
      getType: jest.fn(),
      switchToHttp: jest.fn().mockReturnValue({
        getRequest: () => mockRequest as RequestWithOptionalUser,
        getResponse: jest.fn(),
        getNext: jest.fn(),
      }),
    };
  };

  it('deve permitir acesso quando a rota não declara nenhuma role necessária', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);

    const context = createMockContext();

    expect(guard.canActivate(context)).toBe(true);
  });

  it('deve permitir acesso quando o usuário possui a role permitida', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.ADMIN]);

    const adminUser: AuthUser = {
      id: '507f1f77bcf86cd799439011',
      email: 'admin@example.com',
      roles: [Role.ADMIN],
      tokenVersion: 1,
    };

    const context = createMockContext(adminUser);

    expect(guard.canActivate(context)).toBe(true);
  });

  it('deve lançar ForbiddenException (403) quando o usuário possui uma role negada', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.ADMIN]);

    const regularUser: AuthUser = {
      id: '507f1f77bcf86cd799439012',
      email: 'user@example.com',
      roles: [Role.USER],
      tokenVersion: 1,
    };

    const context = createMockContext(regularUser);

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });

  it('deve lançar ForbiddenException (403) se o usuário não estiver anexado à requisição', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.ADMIN]);

    const context = createMockContext(undefined);

    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });
});
