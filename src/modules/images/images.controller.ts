import {
  Controller,
  Get,
  Patch,
  Post,
  Param,
  Delete,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  Header,
  StreamableFile,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { AuditAction } from '../audit/audit-actions';
import { ImagesService } from './images.service';
import { QueryImageDto } from './dto/query.image.dto';
import { ImageListResponseDto } from './dto/image-list-response.dto';
import { SearchImageDto } from './dto/search.image.dto';
import { ImageStatus } from './enums/image.status.enum';
import { imageDetailsSchema } from './dto/image-details.schema';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { ProcessingParametersDto } from '../processing/dto/processing-parameters.dto';
import { StartJobDto } from '../processing/dto/start-job.dto';
import { JobResponseDto } from '../processing/dto/job-response.dto';
import { JobsService } from '../processing/jobs.service';

@ApiTags('images')
@ApiBearerAuth('bearer')
@ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
@ApiResponse({ status: 403, description: 'Perfil sem permissão' })
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller('images')
export class ImagesController {
  constructor(
    private readonly imagesService: ImagesService,
    private readonly jobsService: JobsService,
  ) {}

  /** Converte query params em filtros validados e encaminha a listagem ao serviço. */
  @Get()
  @ApiOperation({
    summary: 'Lista as imagens do usuário com filtros, ordenação e paginação',
    description:
      'Filtros combinam com AND. A resposta traz `filters` e `sort` aplicados para o cliente refletir o estado na URL.',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada com os filtros e a ordenação aplicados',
    type: ImageListResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Filtros, intervalo de datas ou campo de ordenação inválidos',
  })
  findAll(@Query() query: QueryImageDto, @CurrentUser() user: AuthUser) {
    return this.imagesService.findAllImages(query, user);
  }

  @Get('jobs')
  @ApiOperation({ summary: 'Lista os jobs de processamento do usuário' })
  @ApiResponse({ status: 200, type: [JobResponseDto] })
  listJobs(@CurrentUser() user: AuthUser) {
    return this.jobsService.list(user);
  }

  @Get('jobs/:jobId')
  @ApiOperation({ summary: 'Consulta o estado e a falha de um job' })
  @ApiParam({ name: 'jobId', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 200, type: JobResponseDto })
  @ApiResponse({
    status: 404,
    description: 'Job inexistente ou fora do escopo',
  })
  getJob(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.get(jobId, user);
  }

  @Post('jobs/:jobId/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Enfileira uma nova execução com a configuração do job com falha',
  })
  @ApiParam({ name: 'jobId', schema: { type: 'string', format: 'uuid' } })
  @ApiResponse({ status: 202, type: JobResponseDto })
  @ApiResponse({
    status: 404,
    description: 'Job inexistente ou fora do escopo',
  })
  @ApiResponse({
    status: 409,
    description: 'Job ou imagem indisponível para nova execução',
  })
  retryJob(
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.retry(jobId, user);
  }

  /** Busca imagens próprias pelo prefixo normalizado do nome, com paginação. */
  @Get('search')
  @ApiOperation({
    summary:
      'Busca imagens do usuário pelo nome com os mesmos filtros da galeria',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada com os filtros e a ordenação aplicados',
    type: ImageListResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Termo de busca ou filtros inválidos',
  })
  search(@Query() query: SearchImageDto, @CurrentUser() user: AuthUser) {
    return this.imagesService.searchImages(query, user);
  }

  /** Busca uma imagem individual, respeitando a identidade extraída do JWT. */
  @Get(':id')
  @ApiOperation({ summary: 'Obtém detalhes de uma imagem específica' })
  @ApiParam({ name: 'id', description: 'ObjectId da imagem' })
  @ApiResponse({
    status: 200,
    description: 'Detalhes da imagem',
    schema: imageDetailsSchema,
  })
  @ApiResponse({ status: 403, description: 'Imagem pertence a outro usuário' })
  @ApiResponse({ status: 404, description: 'Imagem não encontrada' })
  findOne(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.imagesService.findOneImage(id, user);
  }

  @AuditAction({
    action: 'image.downloaded',
    targetType: 'image',
    targetId: ({ request }) => request.params?.id ?? '',
    metadata: ({ request }) => ({ kind: request.params?.kind ?? 'unknown' }),
  })
  @Get(':id/artifacts/:kind')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary: 'Obtém o arquivo original, a prévia ou o resultado de uma imagem',
  })
  @ApiParam({ name: 'kind', enum: ['original', 'preview', 'processed'] })
  @ApiResponse({ status: 200, description: 'Conteúdo binário do arquivo' })
  @ApiResponse({ status: 404, description: 'Imagem ou arquivo não encontrado' })
  async artifact(
    @Param('id') id: string,
    @Param('kind') kind: string,
    @CurrentUser() user: AuthUser,
  ): Promise<StreamableFile> {
    const { content, mimeType } = await this.imagesService.readArtifact(
      id,
      kind,
      user,
    );
    return new StreamableFile(content, { type: mimeType });
  }

  /** Atualiza metadados permitidos; validação global rejeita campos extras no corpo. */
  @Patch(':id')
  @ApiOperation({ summary: 'Atualiza metadados da imagem' })
  @ApiParam({ name: 'id', description: 'ObjectId da imagem' })
  @ApiResponse({ status: 200, description: 'Imagem atualizada com sucesso' })
  @ApiResponse({ status: 400, description: 'Payload inválido' })
  @ApiResponse({ status: 404, description: 'Imagem não encontrada' })
  update(
    @Param('id') id: string,
    @Body()
    dto: {
      originalName?: string;
      status?: ImageStatus;
      projectId?: string | null;
      effect?: string;
    },
    @CurrentUser() user: AuthUser,
  ) {
    return this.imagesService.updateImage(id, dto, user);
  }

  /** Mantém o legado sem modelId; com modelId, enfileira um job via JobsService.start. */
  @Post(':id/reprocess')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reprocessa uma imagem com um efeito',
    description:
      'Com `modelId` no corpo, delega a `JobsService.start` e devolve o job, inclusive `duplicate: true` se já houver job ativo; sem `modelId`, mantém o comportamento legado.',
  })
  @ApiParam({ name: 'id', description: 'ObjectId da imagem' })
  @ApiResponse({
    status: 200,
    description:
      'Imagem marcada para reprocessamento (legado) ou job devolvido',
    schema: {
      oneOf: [imageDetailsSchema, { $ref: getSchemaPath(JobResponseDto) }],
    },
  })
  @ApiResponse({ status: 404, description: 'Imagem não encontrada' })
  @ApiResponse({
    status: 409,
    description: 'Original indisponível (EXPIRED ou upload ausente)',
  })
  @ApiResponse({
    status: 422,
    description: 'Parâmetro desconhecido para o modelo selecionado',
  })
  reprocess(
    @Param('id') id: string,
    @Body() dto: ProcessingParametersDto,
    @CurrentUser() user: AuthUser,
  ) {
    const modelId = dto.modelId?.trim();
    if (modelId) {
      return this.jobsService.start(id, { ...dto, modelId }, user);
    }
    return this.imagesService.reprocessImage(id, dto, user);
  }

  @Post(':id/process')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Enfileira um job de processamento de IA para a imagem',
  })
  @ApiParam({ name: 'id', description: 'ObjectId da imagem' })
  @ApiResponse({
    status: 202,
    description: 'Job enfileirado',
    type: JobResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Configuração de IA inválida' })
  @ApiResponse({ status: 404, description: 'Imagem não encontrada' })
  @ApiResponse({
    status: 409,
    description:
      'Original indisponível para reprocessamento. Duplicata de job ativo retorna 202 com `duplicate: true`, não 409.',
  })
  @ApiResponse({
    status: 422,
    description: 'Parâmetro desconhecido para o modelo',
  })
  startProcessing(
    @Param('id') id: string,
    @Body() dto: StartJobDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.jobsService.start(id, dto, user);
  }

  /** Exclui a imagem e seus arquivos armazenados. */
  @AuditAction({
    action: 'image.deleted',
    targetType: 'image',
    targetId: ({ request }) => request.params?.id ?? '',
  })
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Exclui uma imagem e seus arquivos' })
  @ApiParam({ name: 'id', description: 'ObjectId da imagem' })
  @ApiResponse({ status: 204, description: 'Imagem removida com sucesso' })
  @ApiResponse({ status: 404, description: 'Imagem não encontrada' })
  remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.imagesService.removeImage(id, user);
  }
}
