import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Role } from '../users/enums/role.enum';
import { AdminMetricsService } from './admin-metrics.service';
import { AdminMetricsResponseDto } from './dto/admin-metrics-response.dto';
import { QueryAdminMetricsDto } from './dto/query-admin-metrics.dto';

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('admin/metrics')
export class AdminMetricsController {
  constructor(private readonly adminMetricsService: AdminMetricsService) {}

  @Get()
  @ApiOperation({ summary: 'Métricas administrativas de uso (ADMIN)' })
  @ApiOkResponse({
    description: 'Contagens, volumes e taxas do período atual e anterior.',
    type: AdminMetricsResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  @ApiResponse({ status: 400, description: 'Parâmetro de consulta inválido.' })
  @ApiResponse({ status: 503, description: 'Agregações indisponíveis.' })
  getMetrics(
    @Query() query: QueryAdminMetricsDto,
  ): Promise<AdminMetricsResponseDto> {
    return this.adminMetricsService.getMetrics(query.period);
  }
}
