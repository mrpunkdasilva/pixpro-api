import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { RolesGuard } from '../../auth/guards/roles.guard';
import type { AuthUser } from '../../auth/strategies/jwt.strategy';
import { Role } from '../../users/enums/role.enum';
import {
  ProjectAiConfigResponseDto,
  UpdateProjectAiConfigDto,
  ValidateProjectAiConfigResponseDto,
} from './dto/ai-config.dto';
import { ProjectAiConfigService } from './project-ai-config.service';

@ApiTags('project-ai-config')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller('projects/:projectId/ai-config')
export class ProjectAiConfigController {
  constructor(private readonly configService: ProjectAiConfigService) {}

  @Get()
  @ApiOperation({
    summary: 'Lê a configuração de IA do projeto e os valores efetivos',
  })
  @ApiParam({ name: 'projectId', description: 'ID do projeto' })
  @ApiOkResponse({ type: ProjectAiConfigResponseDto })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  get(@Param('projectId') projectId: string, @CurrentUser() user: AuthUser) {
    return this.configService.get(projectId, user);
  }

  @Post('validate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Valida uma configuração de IA sem persistir nem chamar o provider',
  })
  @ApiParam({ name: 'projectId', description: 'ID do projeto' })
  @ApiOkResponse({ type: ValidateProjectAiConfigResponseDto })
  @ApiResponse({
    status: 400,
    description: 'Configuração inválida, com erros por campo',
  })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  validate(
    @Param('projectId') projectId: string,
    @Body() dto: UpdateProjectAiConfigDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.configService.validate(projectId, dto, user);
  }

  @Patch()
  @ApiOperation({ summary: 'Atualiza a configuração de IA do projeto' })
  @ApiParam({ name: 'projectId', description: 'ID do projeto' })
  @ApiOkResponse({ type: ProjectAiConfigResponseDto })
  @ApiResponse({
    status: 400,
    description: 'Configuração inválida, com erros por campo',
  })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({
    status: 403,
    description: 'Apenas o proprietário pode alterar a configuração',
  })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  update(
    @Param('projectId') projectId: string,
    @Body() dto: UpdateProjectAiConfigDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.configService.update(projectId, dto, user);
  }
}
