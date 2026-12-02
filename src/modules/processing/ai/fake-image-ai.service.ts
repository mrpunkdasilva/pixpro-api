import { Injectable, Logger } from '@nestjs/common';
import { ImageAiProvider, DetectionResult } from './image-ai.provider';

@Injectable()
export class FakeImageAiService implements ImageAiProvider {
  private readonly logger = new Logger(FakeImageAiService.name);

  // Simula latência e resultados para desenvolvimento sem chamar um serviço externo.
  async detectObjects(buffer: Buffer): Promise<DetectionResult[]> {
    this.logger.log(`[Fake AI] Analisando imagem de ${buffer.length} bytes...`);

    await new Promise((resolve) => setTimeout(resolve, 800));

    return [
      { label: 'Pessoa', confidence: 0.98 },
      { label: 'Carro', confidence: 0.85 },
    ];
  }
}
