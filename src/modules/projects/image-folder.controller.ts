import { Body, Controller, Param, Patch, UseGuards } from '@nestjs/common';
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
import { MoveImageFolderDto } from './dto/move-image-folder.dto';
import { ProjectFoldersService } from './project-folders.service';

@ApiTags('images')
@ApiBearerAuth('bearer')
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller('images')
export class ImageFolderController {
  constructor(private readonly foldersService: ProjectFoldersService) {}

  @Patch(':id/folder')
  @ApiOperation({
    summary: 'Move uma imagem para uma pasta ou para a raiz do projeto',
  })
  @ApiParam({ name: 'id', description: 'ID da imagem' })
  @ApiResponse({ status: 200, description: 'Imagem movida com sucesso' })
  @ApiResponse({
    status: 400,
    description: 'Imagem sem projeto ou pasta de destino de outro projeto',
  })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
  @ApiResponse({
    status: 403,
    description: 'Apenas o proprietário ou ADMIN pode gerenciar pastas',
  })
  @ApiResponse({
    status: 404,
    description: 'Imagem, projeto ou pasta não encontrado',
  })
  moveImage(
    @Param('id') imageId: string,
    @Body() dto: MoveImageFolderDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.foldersService.moveImageByImageId(imageId, dto, user);
  }
}
