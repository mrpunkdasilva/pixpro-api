import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Ip,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { AuditAction, readString } from '../audit/audit-actions';
import { AuthService } from './auth.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { LoginDto, LoginResponseDto } from './dto/login.dto';
import { RefreshResponseDto, RefreshTokenDto } from './dto/refresh.dto';
import { RegisterDto, UserProfileDto } from './dto/register.dto';
import { RegisterRateLimiterService } from './rate-limit/register-rate-limiter.service';
import {
  MAX_REFRESHES_PER_USER,
  REFRESH_WINDOW_SECONDS,
  RefreshRateLimitedException,
} from './rate-limit/refresh-rate-limiter.service';
import { ForgotPasswordDto } from './dto/forgotPassword.dto.';
import { ResetPasswordDto } from './dto/resetPassword.dto';
import type { AuthUser } from './strategies/jwt.strategy';

// Rotas de autenticação; somente o logout exige access token.
// Os decorators do Nest transformam estes métodos em endpoints e o guard do logout
// valida o JWT antes de @CurrentUser ler req.user.
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly registerLimiter: RegisterRateLimiterService,
  ) {}

  /** Cria uma conta USER após aplicar o limite de cadastros por IP. */
  @Post('register')
  @ApiOperation({ summary: 'Cria uma conta (papel USER)' })
  @ApiResponse({ status: 201, type: UserProfileDto })
  @ApiResponse({ status: 400, description: 'Payload inválido' })
  @ApiResponse({ status: 409, description: 'E-mail já cadastrado' })
  @ApiResponse({
    status: 429,
    description: 'Mais de 5 cadastros por IP na janela de 1 hora (Retry-After)',
  })
  async register(
    @Body() dto: RegisterDto,
    @Ip() ip: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    // Antes de criar o usuário. O header é definido aqui para o filtro de
    // exceções existente (que não foi alterado) enviá-lo junto com o 429.
    const limit = await this.registerLimiter.consume(ip ?? 'unknown');
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException(
        'Muitas tentativas de cadastro. Tente novamente mais tarde.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return this.auth.register(dto);
  }

  /** Valida as credenciais e devolve access e refresh tokens. */
  @AuditAction({
    action: 'auth.login_succeeded',
    failedAction: 'auth.login_failed',
    targetType: 'user',
    targetId: ({ result, request }) =>
      readString(result, ['user', 'id']) ??
      (typeof request.body?.email === 'string' ? request.body.email : ''),
    targetEmail: ({ result, request }) =>
      readString(result, ['user', 'email']) ??
      (typeof request.body?.email === 'string'
        ? request.body.email
        : undefined),
    targetDisplay: ({ result, request }) =>
      readString(result, ['user', 'email']) ??
      (typeof request.body?.email === 'string'
        ? request.body.email
        : undefined),
    metadata: ({ request }) => ({ source: 'password', ip: request.ip ?? '' }),
  })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Autentica e emite access e refresh token' })
  @ApiResponse({ status: 200, type: LoginResponseDto })
  @ApiResponse({ status: 400, description: 'Payload inválido' })
  @ApiResponse({ status: 401, description: 'Credenciais inválidas' })
  @ApiResponse({
    status: 429,
    description: 'Falhas de login demais (por e-mail ou por IP)',
  })
  login(@Body() dto: LoginDto, @Ip() ip: string) {
    return this.auth.login(dto, ip ?? 'unknown');
  }

  /** Rotaciona o refresh token e propaga Retry-After quando o limite é excedido. */
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Troca o refresh token por um novo par (rotação com detecção de reuso)',
    description: [
      'Rotação de refresh token (US-018):',
      '',
      '- Cada refresh devolve um **novo par** `{ accessToken, refreshToken }`.',
      '- O refresh token enviado é **invalidado na hora**: só o último recebido vale.',
      '- **Reuso**: apresentar um refresh token que já foi rotacionado é tratado como roubo de token. ' +
        'A **cadeia inteira é revogada** (inclusive o token mais recente) e a resposta é `401`; ' +
        'o usuário precisa fazer login novamente. Clientes não devem disparar refreshes ' +
        'concorrentes com o mesmo token: o segundo conta como reuso.',
      '- O novo access token carrega os **papéis atuais** do usuário (lidos do banco), ' +
        'então uma mudança de papel vale a partir do próximo refresh.',
      `- **Rate limit por usuário**: no máximo ${MAX_REFRESHES_PER_USER} refreshes a cada ` +
        `${REFRESH_WINDOW_SECONDS} s. Acima disso: \`429\` com header \`Retry-After\`.`,
      '- Login inicia uma nova cadeia; logout e redefinição de senha a encerram.',
    ].join('\n'),
  })
  @ApiResponse({
    status: 200,
    type: RefreshResponseDto,
    description: 'Novo par; o refresh token enviado deixou de valer',
  })
  @ApiResponse({ status: 400, description: 'Payload inválido' })
  @ApiResponse({
    status: 401,
    description:
      'Refresh token inválido, expirado ou já rotacionado. Em caso de reuso de um token rotacionado, toda a cadeia do usuário é revogada.',
  })
  @ApiResponse({
    status: 429,
    description: `Mais de ${MAX_REFRESHES_PER_USER} refreshes do mesmo usuário em ${REFRESH_WINDOW_SECONDS} s`,
    headers: {
      'Retry-After': {
        description: 'Segundos até a janela do rate limit reabrir',
        schema: { type: 'integer' },
      },
    },
  })
  async refresh(
    @Body() dto: RefreshTokenDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    try {
      return await this.auth.refresh(dto);
    } catch (err) {
      // Mesmo padrão do cadastro: o header é definido aqui e o filtro global
      // de exceções o envia junto com o 429.
      if (err instanceof RefreshRateLimitedException) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
      }
      throw err;
    }
  }

  /** Recebe o pedido sem revelar se o e-mail está cadastrado. */
  @Post('forgot-password')
  @HttpCode(HttpStatus.ACCEPTED) // 202 Accepted sempre
  @ApiOperation({ summary: 'Solicita token para redefinição de senha' })
  @ApiResponse({
    status: 202,
    description: 'Solicitação recebida. A resposta não confirma o cadastro.',
  })
  @ApiResponse({ status: 400, description: 'E-mail inválido' })
  async forgotPassword(@Body() dto: ForgotPasswordDto): Promise<void> {
    await this.auth.forgotPassword(dto);
  }

  /** Consome o token de uso único para atualizar a senha. */
  @Post('reset-password')
  @HttpCode(HttpStatus.NO_CONTENT) // 204 No Content
  @ApiOperation({ summary: 'Redefine a senha utilizando token de uso único' })
  @ApiResponse({ status: 204, description: 'Senha atualizada com sucesso' })
  @ApiResponse({
    status: 400,
    description: 'Token inválido/expirado ou payload inválido',
  })
  async resetPassword(@Body() dto: ResetPasswordDto): Promise<void> {
    await this.auth.resetPassword(dto);
  }

  /** Revoga a sessão do usuário identificado pelo guard JWT. */
  @AuditAction({
    action: 'auth.logout',
    targetType: 'user',
    targetId: ({ request }) => request.user?.id ?? '',
    targetEmail: ({ request }) => request.user?.email,
    targetDisplay: ({ request }) => request.user?.email,
  })
  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary:
      'Encerra a sessão em todos os dispositivos (revoga o refresh token)',
  })
  @ApiResponse({
    status: 204,
    description: 'Logout realizado (idempotente: repetir também retorna 204)',
  })
  @ApiResponse({ status: 401, description: 'Access token ausente ou inválido' })
  logout(@CurrentUser() user: AuthUser): Promise<void> {
    return this.auth.logout(user.id);
  }
}
