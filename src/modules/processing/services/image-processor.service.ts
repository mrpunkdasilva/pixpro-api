import { Injectable, Inject } from '@nestjs/common';
import sharp from 'sharp';
import { ImageAiProvider, DetectionResult } from '../ai/image-ai.provider';
import { AiModelCatalogueService } from '../ai/ai-model-catalogue.service';
import { RealImageAiService } from '../ai/real-image-ai.service';

@Injectable()
export class ImageProcessorService {
  constructor(
    // O token de string permite injetar a implementação escolhida no módulo.
    @Inject('IMAGE_AI_PROVIDER') private readonly aiProvider: ImageAiProvider,
    private readonly catalogue: AiModelCatalogueService,
    private readonly realAi: RealImageAiService,
  ) {}

  // Aplica a máscara antes dos efeitos locais e detecta objetos na imagem original.
  async processImage(
    buffer: Buffer,
    effects: string[],
    modelId?: string,
    backgroundModelId?: string,
    upscaleModelId?: string,
    parameters?: Record<string, string | number | boolean>,
  ): Promise<{ processedBuffer: Buffer; detections?: DetectionResult[] }> {
    const model = modelId ? this.catalogue.require(modelId) : undefined;
    const backgroundModel = backgroundModelId
      ? this.catalogue.require(backgroundModelId)
      : model?.operation === 'remove-background'
        ? model
        : undefined;
    const source = effects.includes('remove-background')
      ? await this.realAi.removeBackground(
          buffer,
          backgroundModel ?? this.catalogue.forOperation('remove-background'),
          parameters,
        )
      : buffer;
    const upscaleModel = upscaleModelId
      ? this.catalogue.require(upscaleModelId)
      : model?.operation === 'upscale'
        ? model
        : undefined;
    const upscaleInput =
      effects.includes('upscale') && source !== buffer
        ? await sharp(source).webp({ lossless: true }).toBuffer()
        : source;
    const processedSource = effects.includes('upscale')
      ? await this.realAi.upscale(
          upscaleInput,
          upscaleModel ?? this.catalogue.forOperation('upscale'),
          parameters,
        )
      : source;
    let pipeline = sharp(processedSource);
    let detections =
      model?.operation === 'detect-objects'
        ? await this.realAi.detectObjects(buffer, model, parameters)
        : undefined;

    for (const effect of effects) {
      switch (effect) {
        case 'enhance':
          pipeline = pipeline.normalise().sharpen();
          break;
        case 'grayscale':
          pipeline = pipeline.grayscale();
          break;
        case 'blur':
          pipeline = pipeline.blur(5);
          break;
        case 'sepia':
          pipeline = pipeline.recomb([
            [0.393, 0.769, 0.189],
            [0.349, 0.686, 0.168],
            [0.272, 0.534, 0.131],
          ]);
          break;
        case 'detect-objects':
        case 'object-detection':
          detections ??= await this.aiProvider.detectObjects(buffer);
          break;
        default:
          if (effect.startsWith('resize-')) {
            const width = parseInt(effect.split('-')[1], 10);
            if (!isNaN(width)) pipeline = pipeline.resize({ width });
          }
      }
    }

    const processedBuffer = await pipeline.toFormat('webp').toBuffer();
    return { processedBuffer, detections };
  }
}
