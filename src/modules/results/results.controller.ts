import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { Role } from '../users/enums/role.enum';
import {
  CompletedResultDto,
  ProcessingResultDto,
} from './dto/result-response.dto';
import { ResultsService } from './results.service';

@ApiTags('images')
@ApiBearerAuth('bearer')
@ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
@ApiResponse({ status: 403, description: 'Perfil sem permissão' })
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller('images')
export class ResultsController {
  constructor(private readonly results: ResultsService) {}

  @Get(':id/result')
  @ApiOperation({
    summary: 'Obtém o resultado processado de uma imagem',
    description:
      '200 quando o resultado existe, 202 enquanto o processamento está pendente e 404 quando não há resultado nem job ativo. A imagem de outro usuário também responde 404.',
  })
  @ApiParam({ name: 'id', description: 'ObjectId da imagem' })
  @ApiResponse({
    status: 200,
    description: 'Resultado concluído',
    type: CompletedResultDto,
  })
  @ApiResponse({
    status: 202,
    description: 'Processamento pendente',
    type: ProcessingResultDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Imagem ou resultado não encontrado',
  })
  async getResult(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CompletedResultDto | ProcessingResultDto> {
    const result = await this.results.getResult(id, user);
    response.status(result.statusCode);
    return result.body;
  }
}
