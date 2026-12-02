import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Role } from '../users/enums/role.enum';
import { MetricsService } from './metrics.service';

@ApiTags('metrics')
@ApiBearerAuth('bearer')
@ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
@ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('metrics')
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @ApiProduces('text/plain')
  @ApiOperation({ summary: 'Expõe as métricas Prometheus (ADMIN)' })
  @ApiOkResponse({
    description: 'Séries no formato de exposição do Prometheus.',
    schema: { type: 'string' },
  })
  scrape(): Promise<string> {
    return this.metricsService.render();
  }
}
