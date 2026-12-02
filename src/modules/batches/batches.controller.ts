import 'multer';
import {
  Controller,
  Post,
  Get,
  Param,
  Body,
  UploadedFiles,
  UseInterceptors,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseFilePipe,
  MaxFileSizeValidator,
  FileTypeValidator,
  Query,
  BadRequestException,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { BatchesService } from './batches.service';
import { CreateBatchDto } from './dto/create.batch.dto';
import { QueryBatchDto } from './dto/query.batch.dto';
import { QueryImageDto } from '../images/dto/query.image.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { BatchDocument } from './schemas/batch.schema';
import { ImageDocument } from '../images/schemas/image.schema';
import { ImagesService } from '../images/images.service';
import { MetricsService } from '../metrics/metrics.service';

@ApiTags('batches')
@ApiBearerAuth('bearer')
@ApiResponse({ status: 401, description: 'Token ausente ou inválido' })
@ApiResponse({ status: 403, description: 'Perfil sem permissão' })
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.USER, Role.ADMIN)
@Controller()
export class BatchesController {
  constructor(
    private readonly batchesService: BatchesService,
    private readonly imagesService: ImagesService,
    private readonly metricsService: MetricsService,
  ) {}

  /** Recebe multipart/form-data, valida os arquivos e inicia a criação assíncrona do lote. */
  @Post('projects/:projectId/batches')
  @HttpCode(HttpStatus.ACCEPTED)
  @UseInterceptors(FilesInterceptor('files', 20))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Faz upload de até 20 imagens e cria um lote' })
  @ApiParam({ name: 'projectId', description: 'ObjectId do projeto' })
  @ApiResponse({
    status: 202,
    description: 'Lote aceito para processamento',
    schema: { example: { batchId: '507f1f77bcf86cd799439011' } },
  })
  @ApiResponse({ status: 400, description: 'Payload ou arquivos inválidos' })
  @ApiResponse({
    status: 422,
    description: 'Parâmetro desconhecido para o modelo selecionado',
  })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  async create(
    @Param('projectId') projectId: string,
    @Body() dto: CreateBatchDto,
    @UploadedFiles(
      new ParseFilePipe({
        validators: [
          new MaxFileSizeValidator({ maxSize: 10 * 1024 * 1024 }),
          new FileTypeValidator({ fileType: /(jpg|jpeg|png|webp)$/ }),
        ],
      }),
    )
    files: Express.Multer.File[],
    @CurrentUser() user: AuthUser,
  ): Promise<{ batchId: string }> {
    if (!files || files.length === 0) {
      throw new BadRequestException('Nenhum arquivo enviado');
    }
    const batch = await this.batchesService.createBatch(
      projectId,
      dto,
      files,
      user,
    );
    this.metricsService.observeUpload(
      files.reduce((total, file) => total + file.size, 0),
      files.length,
    );
    return batch;
  }

  /** Delega ao serviço a listagem paginada dos lotes visíveis no projeto. */
  @Get('projects/:projectId/batches')
  @ApiOperation({ summary: 'Lista os lotes de um projeto' })
  @ApiParam({ name: 'projectId', description: 'ObjectId do projeto' })
  @ApiResponse({ status: 200, description: 'Lista paginada de lotes' })
  @ApiResponse({ status: 400, description: 'Filtros inválidos' })
  @ApiResponse({ status: 404, description: 'Projeto não encontrado' })
  async findAll(
    @Param('projectId') projectId: string,
    @Query() query: QueryBatchDto,
    @CurrentUser() user: AuthUser,
  ): Promise<{
    items: BatchDocument[];
    totalItems: number;
    totalPages: number;
    currentPage: number;
  }> {
    return this.batchesService.findAllBatches(projectId, query, user);
  }

  /** Retorna os metadados e contadores de um lote após a checagem de acesso. */
  @Get('batches/:id')
  @ApiOperation({
    summary: 'Obtém detalhes e contadores de um lote específico',
  })
  @ApiParam({ name: 'id', description: 'ObjectId do lote' })
  @ApiOkResponse({
    description:
      'Detalhes do lote, incluindo effectiveAiConfig com modelo, parâmetros resolvidos e origens',
    schema: {
      example: {
        modelId: 'mdl_84f2',
        parameters: { confidence: 0.5 },
        backgroundModelId: 'mdl_6be1',
        upscaleModelId: 'mdl_3df7',
        effectiveAiConfig: {
          modelId: 'mdl_84f2',
          name: 'Rápido',
          provider: 'PixPro',
          operation: 'detect-objects',
          parameters: { confidence: 0.5 },
          sources: {
            modelId: 'project',
            parameters: { confidence: 'request' },
          },
          resolvedAt: '2026-11-26T12:00:00.000Z',
        },
      },
    },
  })
  @ApiResponse({ status: 404, description: 'Lote não encontrado' })
  async findOne(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<BatchDocument> {
    return this.batchesService.findOneBatch(id, user);
  }

  /** Lista as imagens do lote usando os filtros e limites definidos no DTO de consulta. */
  @Get('batches/:id/images')
  @ApiOperation({ summary: 'Lista as imagens de um lote de forma paginada' })
  @ApiParam({ name: 'id', description: 'ObjectId do lote' })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada de imagens do lote',
  })
  @ApiResponse({ status: 400, description: 'Filtros inválidos' })
  @ApiResponse({ status: 404, description: 'Lote não encontrado' })
  async findImages(
    @Param('id') id: string,
    @Query() query: QueryImageDto,
    @CurrentUser() user: AuthUser,
  ): Promise<{
    items: ImageDocument[];
    totalItems: number;
    totalPages: number;
    currentPage: number;
  }> {
    return this.imagesService.findBatchImages(id, query, user);
  }
}
