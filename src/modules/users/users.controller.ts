import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuditAction, readString } from '../audit/audit-actions';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  CreateUserHandler,
  UpdateUserHandler,
  DeleteUserHandler,
  ListUsersHandler,
  GetUserHandler,
} from './cqrs/users.handlers';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { QueryUserDto } from './dto/query-user.dto';
import { UserResponseDto, UsersPageDto } from './dto/user-response.dto';
import { Role } from './enums/role.enum';
import { UserOwnerGuard } from './user-owner.guard';

// Guards aplicados à classe exigem JWT e papel ADMIN; metadados por rota podem
// substituir o papel e o UserOwnerGuard restringe as operações de usuário próprio.
@ApiTags('users')
@ApiBearerAuth('bearer')
@ApiResponse({
  status: 401,
  description: 'Token de acesso ausente ou inválido.',
})
@ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('users')
export class UsersController {
  constructor(
    private readonly createUser: CreateUserHandler,
    private readonly updateUser: UpdateUserHandler,
    private readonly deleteUser: DeleteUserHandler,
    private readonly listUsers: ListUsersHandler,
    private readonly getUser: GetUserHandler,
  ) {}

  /**
   * Permite que ADMIN provisione uma conta normal. O cadastro público é
   * /auth/register; nenhuma dessas operações aceita conceder o papel ADMIN.
   */
  @Post()
  @ApiOperation({
    summary:
      'ADMIN provisiona uma conta USER; cadastro público em /auth/register',
  })
  @ApiResponse({ status: 201, type: UserResponseDto })
  @ApiResponse({ status: 400, description: 'Dados inválidos.' })
  @ApiResponse({ status: 409, description: 'E-mail já cadastrado.' })
  @AuditAction({
    action: 'user.created',
    targetType: 'user',
    targetId: ({ result }) => readString(result, ['id']) ?? '',
    targetEmail: ({ result }) => readString(result, ['email']),
    targetDisplay: ({ result }) => readString(result, ['email']),
  })
  create(@Body() createUserDto: CreateUserDto) {
    return this.createUser.execute(createUserDto);
  }

  /** Lista usuários a partir da projeção de leitura paginada. */
  @Get()
  @ApiOperation({ summary: 'Lista usuários (ADMIN)' })
  @ApiResponse({ status: 200, type: UsersPageDto })
  @ApiResponse({ status: 400, description: 'Filtros inválidos.' })
  findAll(@Query() query: QueryUserDto) {
    return this.listUsers.execute(query);
  }

  /** Consulta um usuário; o guard de propriedade também permite acesso ao dono. */
  @Get(':id')
  @Roles(Role.ADMIN, Role.USER)
  @UseGuards(UserOwnerGuard)
  @ApiOperation({ summary: 'Consulta um usuário (ADMIN ou o próprio USER)' })
  @ApiParam({ name: 'id', description: 'ObjectId do usuário.' })
  @ApiResponse({ status: 200, type: UserResponseDto })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  findOne(@Param('id') id: string) {
    return this.getUser.execute(id);
  }

  /** Atualiza um usuário e agenda a atualização da projeção de leitura. */
  @Patch(':id')
  @Roles(Role.ADMIN, Role.USER)
  @UseGuards(UserOwnerGuard)
  @ApiOperation({ summary: 'Atualiza um usuário (ADMIN ou o próprio USER)' })
  @ApiParam({ name: 'id', description: 'ObjectId do usuário.' })
  @ApiResponse({ status: 200, type: UserResponseDto })
  @ApiResponse({ status: 400, description: 'Dados inválidos.' })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  @AuditAction({
    action: 'user.updated',
    targetType: 'user',
    targetId: ({ request }) => request.params?.id ?? '',
    targetEmail: ({ result }) => readString(result, ['email']),
    targetDisplay: ({ result }) => readString(result, ['email']),
  })
  update(@Param('id') id: string, @Body() updateUserDto: UpdateUserDto) {
    return this.updateUser.execute(id, updateUserDto);
  }

  /** Remove logicamente um usuário para preservar consistência da projeção. */
  @AuditAction({
    action: 'user.deleted',
    targetType: 'user',
    targetId: ({ request }) => request.params?.id ?? '',
  })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Exclui um usuário (ADMIN)' })
  @ApiParam({ name: 'id', description: 'ObjectId do usuário.' })
  @ApiResponse({ status: 204, description: 'Usuário excluído.' })
  @ApiResponse({ status: 404, description: 'Usuário não encontrado.' })
  remove(@Param('id') id: string) {
    return this.deleteUser.execute(id);
  }
}
