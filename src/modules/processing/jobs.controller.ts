import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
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
import {
  JobListResponseDto,
  JobQueueItemDto,
} from './dto/job-queue-response.dto';
import { QueryJobsDto } from './dto/query-jobs.dto';
import { RetryJobDto } from './dto/retry-job.dto';
import { JobsService } from './jobs.service';

@ApiTags('jobs')
@ApiBearerAuth('bearer')
@ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
@ApiResponse({ status: 403, description: 'Perfil sem permissão' })
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller('jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  @Get()
  @ApiOperation({
    summary: 'Lista a fila e o histórico de jobs do usuário autenticado',
    description:
      'Retorna jobs paginados do usuário com filtros por status e imagem, resumo agrupado por status e posição na fila para jobs enfileirados.',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada de jobs e resumo por status',
    type: JobListResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Parâmetros de consulta inválidos' })
  list(@Query() query: QueryJobsDto, @CurrentUser() user: AuthUser) {
    return this.jobsService.listJobs(query, user);
  }

  @Post(':id/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Cria um novo job de reprocessamento a partir de um job existente',
    description:
      'Preserva o job anterior no histórico, aceita novo modelo/parâmetros e limita a cadeia a 3 tentativas.',
  })
  @ApiParam({ name: 'id', description: 'ObjectId do job original' })
  @ApiResponse({
    status: 202,
    description: 'Novo job criado e enfileirado',
    type: JobQueueItemDto,
  })
  @ApiResponse({ status: 400, description: 'Configuração de IA inválida' })
  @ApiResponse({ status: 404, description: 'Job não encontrado' })
  @ApiResponse({
    status: 409,
    description:
      'Job ainda ativo, imagem já em processamento ou arquivo original indisponível',
  })
  @ApiResponse({
    status: 422,
    description:
      'Limite de 3 tentativas da cadeia atingido ou parâmetro inválido para o modelo',
  })
  retry(
    @Param('id') id: string,
    @Body() dto: RetryJobDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.retry(id, dto, user);
  }
}
