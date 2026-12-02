import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ImageAiProvider, DetectionResult } from './image-ai.provider';
import { CircuitBreakerRegistry } from '../circuit-breaker';
import type { ConfiguredAiModel } from './ai-model-catalogue.service';

@Injectable()
export class RealImageAiService implements ImageAiProvider {
  private readonly logger = new Logger(RealImageAiService.name);
  private readonly apiUrl: string;
  private readonly apiKey: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly circuitBreakerRegistry: CircuitBreakerRegistry,
  ) {
    this.apiUrl = this.configService.get<string>('AI_PROVIDER_URL', '');
    this.apiKey = this.configService.get<string>('AI_PROVIDER_KEY', '');
  }

  // Envia a imagem ao provedor configurado e normaliza as previsões para o contrato interno.
  async detectObjects(
    buffer: Buffer,
    model?: ConfiguredAiModel,
    parameters?: Record<string, string | number | boolean>,
  ): Promise<DetectionResult[]> {
    const endpoint = model?.endpoint ?? this.apiUrl;
    if (!endpoint) {
      this.logger.warn(
        'AI_PROVIDER_URL não configurada. Retornando array vazio.',
      );
      return [];
    }

    return this.infer(buffer, endpoint, model, parameters, async (response) => {
      const data = await response.json();
      return data.predictions.map(
        (p: {
          className?: string;
          label?: string;
          probability?: number;
          confidence?: number;
        }) => ({
          label: String(p.className || p.label),
          confidence: Number(p.probability ?? p.confidence),
        }),
      );
    });
  }

  removeBackground(
    buffer: Buffer,
    model: ConfiguredAiModel,
    parameters?: Record<string, string | number | boolean>,
  ): Promise<Buffer> {
    return this.inferImage(buffer, model, parameters);
  }

  upscale(
    buffer: Buffer,
    model: ConfiguredAiModel,
    parameters?: Record<string, string | number | boolean>,
  ): Promise<Buffer> {
    return this.inferImage(buffer, model, parameters, 600_000);
  }

  private inferImage(
    buffer: Buffer,
    model: ConfiguredAiModel,
    parameters?: Record<string, string | number | boolean>,
    timeout?: number,
  ): Promise<Buffer> {
    return this.infer(
      buffer,
      model.endpoint,
      model,
      parameters,
      async (response) => {
        if (
          response.headers.get('content-type')?.split(';')[0] !== 'image/png'
        ) {
          throw new Error('O provedor de imagem deve retornar PNG.');
        }
        return Buffer.from(await response.arrayBuffer());
      },
      timeout,
    );
  }

  private infer<T>(
    buffer: Buffer,
    endpoint: string,
    model: ConfiguredAiModel | undefined,
    parameters: Record<string, string | number | boolean> | undefined,
    read: (response: Response) => Promise<T>,
    timeout = 30_000,
  ): Promise<T> {
    const apiKey = model
      ? model.apiKeyEnv
        ? this.configService.getOrThrow<string>(model.apiKeyEnv)
        : undefined
      : this.apiKey;
    return this.circuitBreakerRegistry.execute(
      model ? `image-ai-provider:${model.id}` : 'image-ai-provider',
      async () => {
        this.logger.debug('Enviando imagem para inferência na IA.');

        let response: Response;
        try {
          response = await fetch(endpoint, {
            method: 'POST',
            signal: AbortSignal.timeout(timeout),
            headers: {
              'Content-Type': 'application/octet-stream',
              ...(parameters && {
                'X-PixPro-Parameters': JSON.stringify(parameters),
              }),
              ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
            },
            // Converte o Buffer do Node para Uint8Array, satisfazendo a tipagem estrita do fetch
            body: new Uint8Array(buffer),
          });
        } catch (error) {
          throw Object.assign(
            new Error('Falha de conexão com o provedor de IA.', {
              cause: error,
            }),
            {
              code:
                error instanceof Error && error.name === 'TimeoutError'
                  ? 'PROVIDER_TIMEOUT'
                  : 'SERVICE_UNAVAILABLE',
            },
          );
        }

        if (!response.ok) {
          const code =
            response.status === 429
              ? 'RATE_LIMITED'
              : response.status === 408
                ? 'PROVIDER_TIMEOUT'
                : response.status >= 500
                  ? 'SERVICE_UNAVAILABLE'
                  : response.status === 400 ||
                      response.status === 415 ||
                      response.status === 422
                    ? 'INVALID_INPUT'
                    : 'PROVIDER_REJECTED';
          throw Object.assign(
            new Error(
              `Erro na API de IA: ${response.statusText} (${response.status})`,
            ),
            { code },
          );
        }

        return read(response);
      },
    );
  }
}
