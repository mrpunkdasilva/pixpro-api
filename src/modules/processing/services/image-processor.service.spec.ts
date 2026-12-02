/* eslint-disable @typescript-eslint/no-explicit-any */
import { Test, TestingModule } from '@nestjs/testing';
import sharp from 'sharp';
import { AiModelCatalogueService } from '../ai/ai-model-catalogue.service';
import { RealImageAiService } from '../ai/real-image-ai.service';
import { ImageProcessorService } from './image-processor.service';

// Mockando a cadeia de métodos do Sharp
jest.mock('sharp', () => {
  const mSharp = {
    grayscale: jest.fn().mockReturnThis(),
    blur: jest.fn().mockReturnThis(),
    recomb: jest.fn().mockReturnThis(),
    resize: jest.fn().mockReturnThis(),
    normalise: jest.fn().mockReturnThis(),
    sharpen: jest.fn().mockReturnThis(),
    toFormat: jest.fn().mockReturnThis(),
    toBuffer: jest.fn().mockResolvedValue(Buffer.from('fake-processed')),
  };
  return jest.fn(() => mSharp);
});

describe('ImageProcessorService', () => {
  let service: ImageProcessorService;
  let aiProviderMock: any;
  const model = { id: 'mdl_84f2', operation: 'detect-objects' };
  const configuredProvider = { detectObjects: jest.fn() };

  beforeEach(async () => {
    aiProviderMock = {
      detectObjects: jest
        .fn()
        .mockResolvedValue([{ label: 'Carro', confidence: 0.95 }]),
    };
    configuredProvider.detectObjects
      .mockReset()
      .mockResolvedValue([{ label: 'real', confidence: 0.8 }]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ImageProcessorService,
        {
          provide: AiModelCatalogueService,
          useValue: { require: () => model },
        },
        { provide: RealImageAiService, useValue: configuredProvider },
        {
          provide: 'IMAGE_AI_PROVIDER',
          useValue: aiProviderMock,
        },
      ],
    }).compile();

    service = module.get<ImageProcessorService>(ImageProcessorService);
  });

  it('deve aplicar efeitos simples sem chamar a IA', async () => {
    const inputBuffer = Buffer.from('fake-original');
    const result = await service.processImage(inputBuffer, [
      'grayscale',
      'blur',
    ]);

    expect(result.processedBuffer).toBeDefined();
    expect(result.detections).toBeUndefined();
    expect(aiProviderMock.detectObjects).not.toHaveBeenCalled();
  });

  it('deve chamar a IA quando o efeito detect-objects for solicitado', async () => {
    const inputBuffer = Buffer.from('fake-original');
    const result = await service.processImage(inputBuffer, [
      'detect-objects',
      'resize-800',
    ]);

    expect(result.processedBuffer).toBeDefined();
    expect(result.detections).toBeDefined();
    expect(result.detections![0].label).toBe('Carro');
    expect(aiProviderMock.detectObjects).toHaveBeenCalledWith(inputBuffer);
  });

  it('melhora o contraste e a nitidez sem chamar a IA', async () => {
    await service.processImage(Buffer.from('original'), ['enhance']);
    const pipeline = jest.mocked(sharp).mock.results.at(-1)?.value;
    expect(pipeline?.normalise).toHaveBeenCalled();
    expect(pipeline?.sharpen).toHaveBeenCalled();
    expect(aiProviderMock.detectObjects).not.toHaveBeenCalled();
  });

  it('usa o modelo selecionado uma vez e não chama o provedor padrão', async () => {
    const buffer = Buffer.from('original');
    const parameters = { confidence: 0.8 };
    const result = await service.processImage(
      buffer,
      ['detect-objects', 'enhance'],
      model.id,
      undefined,
      undefined,
      parameters,
    );
    expect(configuredProvider.detectObjects).toHaveBeenCalledTimes(1);
    expect(configuredProvider.detectObjects).toHaveBeenCalledWith(
      buffer,
      model,
      parameters,
    );
    expect(aiProviderMock.detectObjects).not.toHaveBeenCalled();
    expect(result.detections).toEqual([{ label: 'real', confidence: 0.8 }]);
  });
});
