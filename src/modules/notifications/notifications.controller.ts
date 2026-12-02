import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { Role } from '../users/enums/role.enum';
import { QueryNotificationsDto } from './dto/query-notifications.dto';
import { NotificationPageDto } from './dto/notification-response.dto';
import { NotificationsService } from './notifications.service';

@ApiTags('notifications')
@ApiBearerAuth('bearer')
@ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
@ApiResponse({ status: 403, description: 'Perfil sem permissão' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'Lista o histórico de notificações do usuário autenticado',
    description:
      'As notificações são ordenadas da mais recente para a mais antiga. O cursor `since` recupera eventos criados depois do cursor informado.',
  })
  @ApiOkResponse({ type: NotificationPageDto })
  @ApiResponse({ status: 400, description: 'Parâmetro ou cursor inválido.' })
  list(
    @Query() query: QueryNotificationsDto,
    @CurrentUser() user: AuthUser,
  ): Promise<NotificationPageDto> {
    if (query.since) {
      return this.notifications.listSince(user.id, query.since, query);
    }
    return this.notifications.list(user.id, query);
  }
}
