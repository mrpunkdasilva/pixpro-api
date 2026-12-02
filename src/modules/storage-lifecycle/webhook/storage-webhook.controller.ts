import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  STORAGE_WEBHOOK_ROUTE,
  STORAGE_WEBHOOK_SIGNATURE_HEADER,
  STORAGE_WEBHOOK_TIMESTAMP_HEADER,
} from './storage-webhook.constants';
import {
  StorageWebhookResult,
  StorageWebhookService,
} from './storage-webhook.service';

const firstHeader = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

/**
 * Recebe notificações do provider de storage. Não usa JWT: a autenticação é a
 * assinatura do corpo, verificada antes de qualquer leitura do conteúdo.
 */
@ApiTags('storage-webhooks')
@Controller(STORAGE_WEBHOOK_ROUTE)
export class StorageWebhookController {
  constructor(private readonly webhooks: StorageWebhookService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Recebe eventos de upload concluído e remoção de objetos',
  })
  @ApiHeader({ name: 'X-Cld-Timestamp', required: true })
  @ApiHeader({ name: 'X-Cld-Signature', required: true })
  @ApiResponse({
    status: 200,
    description: 'Notificação processada, ignorada ou já recebida',
    schema: {
      example: {
        status: 'processed',
        notificationType: 'upload',
        results: [
          {
            kind: 'object.created',
            storageKey: 'projects/p/batches/b/uuid.jpg',
            outcome: 'confirmed',
          },
        ],
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Notificação malformada' })
  @ApiResponse({ status: 401, description: 'Assinatura ausente ou inválida' })
  async receive(
    @Req() request: Request,
    @Headers(STORAGE_WEBHOOK_TIMESTAMP_HEADER)
    timestamp: string | string[] | undefined,
    @Headers(STORAGE_WEBHOOK_SIGNATURE_HEADER)
    signature: string | string[] | undefined,
  ): Promise<StorageWebhookResult> {
    const body: unknown = request.body;
    const rawBody = Buffer.isBuffer(body) ? body : Buffer.alloc(0);

    this.webhooks.verify(
      rawBody,
      firstHeader(timestamp),
      firstHeader(signature),
    );
    return this.webhooks.handle(rawBody);
  }
}
