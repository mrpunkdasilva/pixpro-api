import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AiModelCatalogueService,
  AiModelDto,
} from './ai-model-catalogue.service';

@ApiTags('ai-models')
@ApiBearerAuth('bearer')
@ApiUnauthorizedResponse({ description: 'Token ausente ou inválido' })
@UseGuards(AuthGuard('jwt'))
@Controller('ai-models')
export class AiModelCatalogueController {
  constructor(private readonly catalogue: AiModelCatalogueService) {}

  @Get()
  @ApiOperation({
    summary: 'Lista os modelos de IA disponíveis para novos lotes',
  })
  @ApiOkResponse({ type: AiModelDto, isArray: true })
  list(): AiModelDto[] {
    return this.catalogue.list();
  }
}

@Module({
  imports: [ConfigModule],
  controllers: [AiModelCatalogueController],
  providers: [AiModelCatalogueService],
  exports: [AiModelCatalogueService],
})
export class AiModelCatalogueModule {}
