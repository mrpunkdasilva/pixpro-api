import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuditAction } from '../audit/audit-actions';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { ChangePasswordDto } from './dto/change-password.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { PreferencesDto } from './dto/preferences.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UserProfileResponseDto } from './dto/user-profile-response.dto';
import { Role } from './enums/role.enum';
import { UsersService } from './users.service';

@ApiTags('users')
@ApiBearerAuth('bearer')
@ApiResponse({
  status: 401,
  description: 'Token de acesso ausente ou inválido.',
})
@ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller('users/me')
export class UsersMeController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Consulta o perfil da própria conta' })
  @ApiResponse({ status: 200, type: UserProfileResponseDto })
  getProfile(@CurrentUser() user: AuthUser) {
    return this.users.getProfile(user.id);
  }

  @Patch()
  @ApiOperation({ summary: 'Atualiza o perfil da própria conta' })
  @ApiResponse({ status: 200, type: UserProfileResponseDto })
  @ApiResponse({ status: 400, description: 'Dados inválidos.' })
  @ApiResponse({
    status: 409,
    description: 'E-mail já cadastrado (code: email_taken).',
  })
  updateProfile(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.users.updateProfile(user.id, dto);
  }

  @AuditAction({
    action: 'user.password_changed',
    failedAction: 'user.password_change_failed',
    targetType: 'user',
    targetId: ({ request }) => request.user?.id ?? '',
  })
  @Post('change-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Altera a senha da própria conta' })
  @ApiResponse({ status: 204, description: 'Senha alterada.' })
  @ApiResponse({
    status: 400,
    description: 'Senha inválida ou igual à atual.',
  })
  @ApiResponse({
    status: 401,
    description: 'Senha atual inválida (code: invalid_current_password).',
  })
  changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.users.changePassword(user.id, dto);
  }

  @AuditAction({
    action: 'user.deleted',
    failedAction: 'user.deletion_failed',
    targetType: 'user',
    targetId: ({ request }) => request.user?.id ?? '',
  })
  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Exclui a própria conta' })
  @ApiResponse({ status: 204, description: 'Conta excluída.' })
  @ApiResponse({
    status: 401,
    description: 'Senha inválida (code: invalid_password).',
  })
  deleteAccount(@CurrentUser() user: AuthUser, @Body() dto: DeleteAccountDto) {
    return this.users.deleteAccount(user.id, dto);
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Consulta as preferências da própria conta' })
  @ApiResponse({ status: 200, type: PreferencesDto })
  getPreferences(@CurrentUser() user: AuthUser) {
    return this.users.getPreferences(user.id);
  }

  @Patch('preferences')
  @ApiOperation({ summary: 'Atualiza as preferências da própria conta' })
  @ApiResponse({ status: 200, type: PreferencesDto })
  @ApiResponse({ status: 400, description: 'Preferências inválidas.' })
  updatePreferences(
    @CurrentUser() user: AuthUser,
    @Body() dto: PreferencesDto,
  ) {
    return this.users.updatePreferences(user.id, dto);
  }
}
