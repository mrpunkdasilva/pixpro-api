import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { HealthService } from './health.service';
import { HealthReport } from './health.types';

// Sem guard: probes de container/Kubernetes não carregam credenciais.
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  // GET /health é um alias de readiness: reporta API, MongoDB, Redis e Kafka.
  @Get()
  @ApiOperation({ summary: 'Status da API e de todas as dependências' })
  @ApiResponse({ status: 200, description: 'Todas as dependências ativas' })
  @ApiResponse({ status: 503, description: 'Alguma dependência indisponível' })
  check(): Promise<HealthReport> {
    return this.ready();
  }

  @Get('live')
  @ApiOperation({
    summary: 'Liveness: o processo está vivo (sem dependências)',
  })
  @ApiResponse({ status: 200, description: 'Processo ativo' })
  live(): HealthReport {
    return this.health.live();
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness: estado das dependências' })
  @ApiResponse({ status: 200, description: 'Pronto para receber tráfego' })
  @ApiResponse({ status: 503, description: 'Alguma dependência indisponível' })
  // Converte um relatório não pronto em HTTP 503 para o orquestrador retirar tráfego.
  async ready(): Promise<HealthReport> {
    const report = await this.health.ready();
    if (report.status === 'error') {
      throw new ServiceUnavailableException(report);
    }
    return report;
  }
}
