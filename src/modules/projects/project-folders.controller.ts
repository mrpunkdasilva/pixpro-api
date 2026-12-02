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
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { Role } from '../users/enums/role.enum';
import { CreateFolderDto } from './dto/create-folder.dto';
import { MoveImageFolderDto } from './dto/move-image-folder.dto';
import { ProjectFoldersService } from './project-folders.service';

@ApiTags('project-folders')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller('projects')
export class ProjectFoldersController {
  constructor(private readonly foldersService: ProjectFoldersService) {}

  @Get(':projectId/folders')
  @ApiOperation({ summary: 'Lista as pastas de um projeto' })
  @ApiParam({ name: 'projectId', description: 'ID do projeto' })
  @ApiResponse({ status: 200, description: 'Lista de pastas do projeto' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  findAll(
    @Param('projectId') projectId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.foldersService.findAll(projectId, user);
  }

  @Post(':projectId/folders')
  @ApiOperation({ summary: 'Cria uma pasta no projeto' })
  @ApiParam({ name: 'projectId', description: 'ID do projeto' })
  @ApiResponse({ status: 201, description: 'Pasta criada com sucesso' })
  @ApiResponse({ status: 400, description: 'Nome inválido' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({
    status: 403,
    description: 'Apenas o proprietário ou ADMIN pode gerenciar pastas',
  })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  @ApiResponse({ status: 409, description: 'Nome de pasta já utilizado' })
  create(
    @Param('projectId') projectId: string,
    @Body() dto: CreateFolderDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.foldersService.create(projectId, dto, user);
  }

  @Patch(':projectId/folders/:folderId')
  @ApiOperation({ summary: 'Renomeia uma pasta do projeto' })
  @ApiParam({ name: 'projectId', description: 'ID do projeto' })
  @ApiParam({ name: 'folderId', description: 'ID da pasta' })
  @ApiResponse({ status: 200, description: 'Pasta renomeada com sucesso' })
  @ApiResponse({ status: 400, description: 'Nome inválido' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({
    status: 403,
    description: 'Apenas o proprietário ou ADMIN pode gerenciar pastas',
  })
  @ApiResponse({ status: 404, description: 'Projeto ou pasta não encontrado' })
  @ApiResponse({ status: 409, description: 'Nome de pasta já utilizado' })
  rename(
    @Param('projectId') projectId: string,
    @Param('folderId') folderId: string,
    @Body() dto: CreateFolderDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.foldersService.rename(projectId, folderId, dto, user);
  }

  @Delete(':projectId/folders/:folderId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove uma pasta e move suas imagens para a raiz do projeto',
  })
  @ApiParam({ name: 'projectId', description: 'ID do projeto' })
  @ApiParam({ name: 'folderId', description: 'ID da pasta' })
  @ApiResponse({ status: 204, description: 'Pasta removida com sucesso' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({
    status: 403,
    description: 'Apenas o proprietário ou ADMIN pode gerenciar pastas',
  })
  @ApiResponse({ status: 404, description: 'Projeto ou pasta não encontrado' })
  remove(
    @Param('projectId') projectId: string,
    @Param('folderId') folderId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.foldersService.remove(projectId, folderId, user);
  }

  @Patch(':projectId/images/:imageId/folder')
  @ApiOperation({
    summary: 'Move uma imagem para uma pasta ou para a raiz do projeto',
    description: 'Alias compatível de PATCH /api/images/:id/folder.',
  })
  @ApiParam({ name: 'projectId', description: 'ID do projeto' })
  @ApiParam({ name: 'imageId', description: 'ID da imagem' })
  @ApiResponse({ status: 200, description: 'Imagem movida com sucesso' })
  @ApiResponse({
    status: 400,
    description: 'Pasta de destino de outro projeto',
  })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({
    status: 403,
    description: 'Apenas o proprietário ou ADMIN pode gerenciar pastas',
  })
  @ApiResponse({
    status: 404,
    description: 'Projeto, imagem ou pasta não encontrado',
  })
  moveImage(
    @Param('projectId') projectId: string,
    @Param('imageId') imageId: string,
    @Body() dto: MoveImageFolderDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.foldersService.moveImage(projectId, imageId, dto, user);
  }
}
