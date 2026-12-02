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
import { AuditPageDto } from './dto/audit-response.dto';
import { QueryAuditDto } from './dto/query-audit.dto';
import { AuditService } from './audit.service';

@ApiTags('admin')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ADMIN)
@Controller('admin/audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @ApiOperation({ summary: 'Pesquisa trilha de auditoria (ADMIN)' })
  @ApiOkResponse({ type: AuditPageDto })
  @ApiResponse({ status: 400, description: 'Parâmetro inválido.' })
  @ApiResponse({ status: 401, description: 'Token ausente ou inválido.' })
  @ApiResponse({ status: 403, description: 'Permissão insuficiente.' })
  search(@Query() query: QueryAuditDto): Promise<AuditPageDto> {
    return this.audit.search(query);
  }
}
