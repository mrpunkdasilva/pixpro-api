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
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuditAction } from '../audit/audit-actions';
import { ProjectsService } from './projects.service';
import { CreateProjectDto } from './dto/create.project.dto';
import { UpdateProjectDto } from './dto/update.project.dto';
import { DeleteProjectDto } from './dto/delete.project.dto';
import { QueryProjectDto } from './dto/query.project.dto';
import { AddProjectImagesDto } from './dto/add-project-images.dto';
import { SetProjectCoverDto } from './dto/set-project-cover.dto';
import { ReorderProjectImagesDto } from './dto/reorder-project-images.dto';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../users/enums/role.enum';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { RolesGuard } from '../auth/guards/roles.guard';

@ApiTags('projects')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  /** Usa o usuário do JWT para criar um projeto pertencente à conta autenticada. */
  @Post()
  @ApiOperation({
    summary: 'Cria um novo projeto vinculado ao usuário autenticado',
  })
  @ApiResponse({ status: 201, description: 'Projeto criado com sucesso' })
  @ApiResponse({ status: 400, description: 'Payload inválido' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 403, description: 'Perfil sem permissão' })
  create(@Body() dto: CreateProjectDto, @CurrentUser() user: AuthUser) {
    return this.projectsService.create(dto, user);
  }

  /** Encaminha filtros validados e identidade autenticada para a listagem. */
  @Get()
  @ApiOperation({
    summary: 'Lista projetos (todos para ADMIN, próprios para USER)',
  })
  @ApiResponse({ status: 200, description: 'Lista paginada de projetos' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 403, description: 'Perfil sem permissão' })
  findAll(@Query() query: QueryProjectDto, @CurrentUser() user: AuthUser) {
    return this.projectsService.findAll(query, user);
  }

  /** Obtém um projeto por ID; o serviço aplica a regra de proprietário ou administrador. */
  @Get(':id')
  @ApiOperation({ summary: 'Obtém detalhes de um projeto por ID' })
  @ApiResponse({ status: 200, description: 'Detalhes do projeto' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 403, description: 'Perfil sem permissão' })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  findOne(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.projectsService.findOne(id, user);
  }

  /** Adiciona imagens da galeria do usuário ao projeto e retorna o novo total. */
  @Post(':id/images')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Adiciona imagens da galeria ao projeto',
  })
  @ApiResponse({
    status: 200,
    description: 'Imagens adicionadas e contagem atualizada',
  })
  @ApiResponse({
    status: 400,
    description: 'Payload inválido, duplicado ou limite excedido',
  })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({
    status: 403,
    description: 'Projeto ou imagem de outro usuário',
  })
  @ApiResponse({ status: 404, description: 'Projeto ou imagem não encontrado' })
  addImages(
    @Param('id') id: string,
    @Body() dto: AddProjectImagesDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.projectsService.addImages(id, dto, user);
  }

  /** Define uma imagem do próprio projeto como capa. */
  @Patch(':id/cover')
  @ApiOperation({
    summary: 'Define ou remove a capa do projeto',
    description:
      'Envie imageId para definir a capa ou null para removê-la. DELETE /api/projects/:id/cover é um alias compatível.',
  })
  @ApiResponse({
    status: 200,
    description: 'Capa atualizada ou removida com sucesso',
  })
  @ApiResponse({
    status: 400,
    description: 'Payload inválido ou imagem de outro projeto',
  })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 403, description: 'Projeto de outro usuário' })
  @ApiResponse({ status: 404, description: 'Projeto ou imagem não encontrado' })
  setCover(
    @Param('id') id: string,
    @Body() dto: SetProjectCoverDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.projectsService.setCover(id, dto, user);
  }

  /** Remove a capa atual mantendo as imagens no projeto. */
  @Delete(':id/cover')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remove a capa do projeto',
    description:
      'Alias compatível de PATCH /api/projects/:id/cover com imageId null.',
  })
  @ApiResponse({ status: 200, description: 'Capa removida com sucesso' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 403, description: 'Projeto de outro usuário' })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  clearCover(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.projectsService.clearCover(id, user);
  }

  /** Persiste a ordem manual de todas as imagens ativas do projeto. */
  @Patch(':id/images/order')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Reordena as imagens do projeto' })
  @ApiResponse({ status: 204, description: 'Ordem atualizada com sucesso' })
  @ApiResponse({
    status: 400,
    description: 'A lista não contém exatamente as imagens do projeto',
  })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 403, description: 'Projeto de outro usuário' })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  reorderImages(
    @Param('id') id: string,
    @Body() dto: ReorderProjectImagesDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.projectsService.reorderImages(id, dto, user);
  }

  /** Encaminha os campos opcionais validados para atualização do projeto. */
  @Patch(':id')
  @ApiOperation({ summary: 'Atualiza um projeto existente' })
  @ApiResponse({ status: 200, description: 'Projeto atualizado com sucesso' })
  @ApiResponse({ status: 400, description: 'Payload inválido' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 403, description: 'Perfil sem permissão' })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateProjectDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.projectsService.update(id, dto, user);
  }

  /**
   * Cancela os jobs, preserva as imagens na galeria e faz o soft delete.
   * Projetos com imagens exigem o nome digitado no campo confirmation.
   */
  @AuditAction({
    action: 'project.deleted',
    targetType: 'project',
    targetId: ({ request }) => request.params?.id ?? '',
  })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove um projeto (soft delete) e preserva suas imagens',
  })
  @ApiResponse({ status: 204, description: 'Projeto removido com sucesso' })
  @ApiResponse({
    status: 400,
    description: 'Confirmação ausente ou divergente para projeto com imagens',
  })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 403, description: 'Perfil sem permissão' })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  remove(
    @Param('id') id: string,
    @Body() dto: DeleteProjectDto,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    return this.projectsService.remove(id, dto, user);
  }
}
