import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { Role } from '../users/enums/role.enum';
import { AdminUsersService } from './admin-users.service';
import {
  AdminUserRoleDto,
  AdminUserStatusDto,
  UpdateAdminUserDto,
} from './dto/admin-user-commands.dto';
import {
  AdminUserAuditPageDto,
  AdminUserResponseDto,
  AdminUsersPageDto,
} from './dto/admin-users-response.dto';
import {
  QueryAdminUserAuditDto,
  QueryAdminUsersDto,
} from './dto/query-admin-users.dto';

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly adminUsersService: AdminUsersService) {}

  @Get()
  @ApiOperation({ summary: 'Lista usuários com filtros e paginação (ADMIN)' })
  @ApiOkResponse({
    description: 'Página de usuários não removidos.',
    type: AdminUsersPageDto,
  })
  @ApiResponse({ status: 400, description: 'Parâmetro inválido.' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  list(@Query() query: QueryAdminUsersDto): Promise<AdminUsersPageDto> {
    return this.adminUsersService.list(query);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Altera papel e/ou status de um usuário (ADMIN)',
    description:
      'Alias legados: PATCH /admin/users/:id/role e PATCH /admin/users/:id/status.',
  })
  @ApiParam({ name: 'id', description: 'ID do usuário alvo' })
  @ApiOkResponse({
    description: 'Usuário atualizado.',
    type: AdminUserResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Parâmetro inválido.' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  @ApiResponse({
    status: 409,
    description:
      'Um ADMIN não pode suspender ou rebaixar a própria conta (code: admin_user_self_action_forbidden).',
  })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateAdminUserDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<AdminUserResponseDto> {
    return this.adminUsersService.update(id, dto, actor);
  }

  @Patch(':id/role')
  @ApiOperation({
    summary: 'Alias: altera o papel de um usuário (ADMIN)',
  })
  @ApiParam({ name: 'id', description: 'ID do usuário alvo' })
  @ApiOkResponse({
    description: 'Usuário atualizado.',
    type: AdminUserResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Parâmetro inválido.' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  @ApiResponse({
    status: 409,
    description:
      'Um ADMIN não pode rebaixar a própria conta (code: admin_user_self_action_forbidden).',
  })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  changeRole(
    @Param('id') id: string,
    @Body() dto: AdminUserRoleDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<AdminUserResponseDto> {
    return this.adminUsersService.changeRole(id, dto.role, actor);
  }

  @Patch(':id/status')
  @ApiOperation({
    summary: 'Alias: ativa ou desativa um usuário (ADMIN)',
  })
  @ApiParam({ name: 'id', description: 'ID do usuário alvo' })
  @ApiOkResponse({
    description: 'Usuário atualizado.',
    type: AdminUserResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Parâmetro inválido.' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  @ApiResponse({
    status: 409,
    description:
      'Um ADMIN não pode desativar a própria conta (code: admin_user_self_action_forbidden).',
  })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  setStatus(
    @Param('id') id: string,
    @Body() dto: AdminUserStatusDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<AdminUserResponseDto> {
    return this.adminUsersService.setStatus(id, dto.status, actor);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove logicamente um usuário e revoga suas sessões (ADMIN)',
  })
  @ApiParam({ name: 'id', description: 'ID do usuário alvo' })
  @ApiResponse({ status: 204, description: 'Usuário removido.' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  @ApiResponse({
    status: 409,
    description:
      'Um ADMIN não pode remover a própria conta (code: admin_user_self_action_forbidden).',
  })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  deleteUser(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<void> {
    return this.adminUsersService.deleteUser(id, actor);
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Solicita redefinição de senha para um usuário (ADMIN)',
    description: 'Alias legado: POST /admin/users/:id/password-reset.',
  })
  @ApiParam({ name: 'id', description: 'ID do usuário alvo' })
  @ApiAcceptedResponse({ description: 'Pedido de redefinição registrado.' })
  @ApiResponse({ status: 400, description: 'Parâmetro inválido.' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  requestPasswordReset(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<void> {
    return this.adminUsersService.requestPasswordReset(id, actor);
  }

  @Post(':id/password-reset')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Alias: solicita redefinição de senha para um usuário (ADMIN)',
  })
  @ApiParam({ name: 'id', description: 'ID do usuário alvo' })
  @ApiAcceptedResponse({ description: 'Pedido de redefinição registrado.' })
  @ApiResponse({ status: 400, description: 'Parâmetro inválido.' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  requestPasswordResetAlias(
    @Param('id') id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<void> {
    return this.adminUsersService.requestPasswordReset(id, actor);
  }

  @Get(':id/audit')
  @ApiOperation({ summary: 'Histórico de ações administrativas de um usuário' })
  @ApiParam({ name: 'id', description: 'ID do usuário alvo' })
  @ApiOkResponse({
    description: 'Página de auditoria.',
    type: AdminUserAuditPageDto,
  })
  @ApiResponse({ status: 400, description: 'Parâmetro inválido.' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  listAudit(
    @Param('id') id: string,
    @Query() query: QueryAdminUserAuditDto,
  ): Promise<AdminUserAuditPageDto> {
    return this.adminUsersService.listAudit(id, query.page, query.limit);
  }
}
