import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  // AuthGuard('jwt') delega a extração e validação do bearer token ao Passport.
  handleRequest<TUser>(err: unknown, user: TUser | false | null): TUser {
    if (err) throw err;
    if (!user) {
      throw new UnauthorizedException('Token de acesso ausente ou inválido.');
    }
    return user;
  }
}
