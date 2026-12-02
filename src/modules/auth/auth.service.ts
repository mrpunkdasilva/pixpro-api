import {
  ConflictException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import { EventPublisher } from '../events/event-publisher';
import { LocalPasswordResetInbox } from '../notifications/local-password-reset-inbox.service';
import { UsersService } from '../users/users.service';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh.dto';
import { LoginRateLimiterService } from './rate-limit/login-rate-limiter.service';
import {
  RefreshRateLimitedException,
  RefreshRateLimiterService,
} from './rate-limit/refresh-rate-limiter.service';
import { RegisterDto } from './dto/register.dto';
import { BadRequestException } from '@nestjs/common';
import { ResetPasswordDto } from './dto/resetPassword.dto';
import { ForgotPasswordDto } from './dto/forgotPassword.dto.';
import { Role } from '../users/enums/role.enum';
import { verifyPassword } from './password-verifier';

// Mensagem única para qualquer falha de credencial (não revela o motivo).
export const INVALID_CREDENTIALS = 'Credenciais inválidas.';
export const EMAIL_TAKEN = 'E-mail já cadastrado.';
// Mensagem única para refresh token ausente, inválido, expirado ou já rotacionado.
export const INVALID_REFRESH_TOKEN = 'Refresh token inválido.';

export const USER_PASSWORD_RESET_REQUESTED = 'user.password-reset-requested';
export const USERS_TOPIC = 'users';
export const USER_REGISTERED = 'user.registered';
export const USER_LOGGED_OUT = 'user.logged_out';
export const USER_REFRESH_TOKEN_REUSED = 'user.refresh_token_reused';

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

// Converte "7d", "15m", "30s", "12h" em milissegundos.
function toMs(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value);
  if (!match) throw new Error(`Duração inválida: "${value}" (ex.: 15m, 7d)`);
  return Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS];
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly bcryptCost: number;
  private readonly refreshTtlMs: number;

  constructor(
    private readonly users: UsersService,
    private readonly jwt: JwtService,
    private readonly limiter: LoginRateLimiterService,
    private readonly refreshLimiter: RefreshRateLimiterService,
    config: ConfigService,
    // Sempre injetado pelo Nest (EventsModule); @Optional só mantém compatível
    // quem constrói o service sem publisher.
    @Optional() private readonly events?: EventPublisher,
    @Optional() private readonly localResetInbox?: LocalPasswordResetInbox,
  ) {
    this.bcryptCost = config.get<number>('BCRYPT_COST', 12);
    this.refreshTtlMs = toMs(
      config.get<string>('JWT_REFRESH_EXPIRES_IN', '7d'),
    );
  }

  /** Cria uma conta USER e publica o evento de cadastro após persistir. */
  async register(dto: RegisterDto) {
    const email = normalizeEmail(dto.email);
    if (await this.users.existsByEmail(email)) {
      throw new ConflictException(EMAIL_TAKEN);
    }

    const passwordHash = await bcrypt.hash(dto.password, this.bcryptCost);
    // O payload (com a senha) nunca é logado.
    const created = await this.users.createWithHash({
      name: dto.name,
      email,
      passwordHash,
      roles: [Role.USER],
    });

    await this.publishUserEvent(USER_REGISTERED, created.id, {
      email: created.email,
    });
    return created;
  }

  /** Confere a senha, aplica o limite de falhas e emite um novo par de tokens. */
  async login(dto: LoginDto, ip: string) {
    const email = normalizeEmail(dto.email);
    await this.limiter.assertAllowed(email, ip); // 429 ao atingir o limite

    const user = await this.users.findAuthByEmail(email);
    const passwordOk =
      !!user && (await verifyPassword(dto.password, user.passwordHash));
    if (!user || !passwordOk) {
      await this.limiter.recordFailure(email, ip); // só falhas são contadas
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    await this.limiter.reset(email); // sucesso zera o contador do e-mail

    const accessToken = await this.jwt.signAsync(
      {
        sub: user.id,
        email: user.email,
        roles: user.roles,
        tokenVersion: user.tokenVersion ?? 0,
      },
      { expiresIn: '15m' },
    );

    // Refresh token opaco: só o SHA-256 é persistido.
    const refreshToken = randomBytes(32).toString('base64url');
    await this.users.saveRefreshToken(
      user.id,
      createHash('sha256').update(refreshToken).digest('hex'),
      new Date(Date.now() + this.refreshTtlMs),
    );

    this.logger.log(`Login realizado: userId=${user.id}`);
    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        roles: user.roles,
      },
    };
  }

  // Refresh com rotação (US-018):
  //  1. Descobre o dono do token (atual OU já rotacionado). Desconhecido: 401.
  //  2. Rate limit por usuário (429 + Retry-After), antes de mexer na cadeia.
  //  3. Token atual e válido: troca atômica pelo novo; o antigo vira histórico
  //     e deixa de valer. O access token sai com os papéis ATUAIS do banco.
  //  4. Token já rotacionado (reuso): revoga a cadeia inteira e responde 401.
  //     O usuário precisa fazer login de novo em todos os dispositivos.
  async refresh(dto: RefreshTokenDto) {
    const presentedHash = sha256(dto.refreshToken);

    const owner = await this.users.findRefreshTokenOwner(presentedHash);
    if (!owner) throw new UnauthorizedException(INVALID_REFRESH_TOKEN);

    const limit = await this.refreshLimiter.consume(owner.id);
    if (!limit.allowed) {
      this.logger.warn(`Refresh limitado: userId=${owner.id}`);
      throw new RefreshRateLimitedException(limit.retryAfterSeconds);
    }

    const refreshToken = randomBytes(32).toString('base64url');
    const user = await this.users.rotateRefreshToken(
      presentedHash,
      sha256(refreshToken),
      new Date(Date.now() + this.refreshTtlMs),
    );

    if (!user) {
      // Não é o token atual: ou expirou, ou já foi rotacionado (reuso).
      const revokedUserId =
        await this.users.revokeRefreshTokenChain(presentedHash);
      if (revokedUserId) {
        this.logger.warn(
          `Reuso de refresh token detectado; cadeia revogada: userId=${revokedUserId}`,
        );
        await this.publishUserEvent(USER_REFRESH_TOKEN_REUSED, revokedUserId, {
          occurredAt: new Date().toISOString(),
        });
      }
      throw new UnauthorizedException(INVALID_REFRESH_TOKEN);
    }

    const accessToken = await this.jwt.signAsync(
      {
        sub: user.id,
        email: user.email,
        roles: user.roles,
        tokenVersion: user.tokenVersion ?? 0,
      },
      {
        expiresIn: '15m',
      },
    );
    return { accessToken, refreshToken };
  }

  // Logout (US-016): remove o refresh token do usuário. Como só existe um por
  // usuário, a sessão acaba em todos os dispositivos e qualquer refresh
  // seguinte retorna 401. Idempotente: repetir não muda o resultado.
  async logout(userId: string): Promise<void> {
    await this.users.clearRefreshToken(userId);
    const occurredAt = new Date().toISOString();
    this.logger.log(`Logout realizado: userId=${userId}, at=${occurredAt}`);
    await this.publishUserEvent(USER_LOGGED_OUT, userId, { occurredAt });
  }

  // O evento sai DEPOIS de salvar e nunca derruba a operação: falha vira warn.
  // O payload leva só o necessário (sem senha, hash nem tokens).
  private async publishUserEvent(
    type: string,
    userId: string,
    data: Record<string, unknown>,
  ) {
    try {
      await this.events?.publish(USERS_TOPIC, { type, userId, ...data });
    } catch (err) {
      this.logger.warn(
        `Falha ao publicar ${type}: userId=${userId}, motivo=${(err as Error).message}`,
      );
    }
  }

  /** Publica o token de redefinição para o fluxo de notificação. */
  private async publishPasswordReset(
    userId: string,
    email: string,
    token: string,
  ) {
    try {
      await this.events?.publish(USERS_TOPIC, {
        type: USER_PASSWORD_RESET_REQUESTED,
        userId,
        email,
        token,
      });
    } catch (err) {
      this.logger.warn(
        `Falha ao publicar ${USER_PASSWORD_RESET_REQUESTED}: userId=${userId}, motivo=${(err as Error).message}`,
      );
    }
  }

  /** Envia token de uso único sem confirmar se o endereço existe. */
  async forgotPassword(dto: ForgotPasswordDto): Promise<void> {
    const email = normalizeEmail(dto.email);
    const user = await this.users.findByEmail(email);
    if (user) {
      // Token opaco de uso único
      const rawToken = randomBytes(32).toString('base64url');
      const tokenHash = sha256(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutos

      await this.users.savePasswordResetToken(user.id, tokenHash, expiresAt);

      await this.publishPasswordReset(user.id, user.email, rawToken);
      await this.localResetInbox?.deliver(user.email, rawToken);
    }
    // Se o e-mail não existir, retorna silenciosamente (anti-enumeração)
  }

  /** Valida o token de redefinição e invalida as sessões após trocar a senha. */
  async resetPassword(dto: ResetPasswordDto): Promise<void> {
    const tokenHash = sha256(dto.token);
    const user = await this.users.findByResetToken(tokenHash);

    if (!user) {
      throw new BadRequestException('Token inválido ou expirado.');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, this.bcryptCost);

    const changed = await this.users.completePasswordReset(
      user.id,
      tokenHash,
      passwordHash,
    );
    if (!changed) {
      throw new BadRequestException('Token inválido ou expirado.');
    }

    this.logger.log(`Senha redefinida com sucesso: userId=${user.id}`);
  }
}
