import { createValidationPipe } from '../../shared/validation/validation-pipe.factory';
import { ProcessingParametersDto } from './processing-parameters.dto';

describe('ProcessingParametersDto', () => {
  const pipe = createValidationPipe();

  it('aceita effect, modelId e parameters opcionais', async () => {
    const result = await pipe.transform(
      {
        effect: 'detect-objects',
        modelId: 'mdl_84f2',
        parameters: { confidence: 0.8 },
      },
      { type: 'body', metatype: ProcessingParametersDto, data: '' },
    );

    expect(result).toMatchObject({
      effect: 'detect-objects',
      modelId: 'mdl_84f2',
      parameters: { confidence: 0.8 },
    });
  });

  it('rejeita parâmetros que não são um objeto', async () => {
    await expect(
      pipe.transform(
        { parameters: 'confidence=0.8' },
        { type: 'body', metatype: ProcessingParametersDto, data: '' },
      ),
    ).rejects.toBeDefined();
  });

  it('rejeita propriedades extras no DTO', async () => {
    await expect(
      pipe.transform(
        { unexpected: true },
        { type: 'body', metatype: ProcessingParametersDto, data: '' },
      ),
    ).rejects.toBeDefined();
  });

  it('faz trim do modelId antes da validação e do branch do controller', async () => {
    const result = await pipe.transform(
      { modelId: '  mdl_84f2  ' },
      { type: 'body', metatype: ProcessingParametersDto, data: '' },
    );

    expect(result).toMatchObject({ modelId: 'mdl_84f2' });
  });

  it.each(['', '   '])(
    'rejeita modelId vazio ou somente espaços (%p)',
    async (modelId) => {
      await expect(
        pipe.transform(
          { modelId },
          { type: 'body', metatype: ProcessingParametersDto, data: '' },
        ),
      ).rejects.toBeDefined();
    },
  );

  it('aceita a ausência de modelId para o caminho legado', async () => {
    await expect(
      pipe.transform(
        { effect: 'enhance' },
        { type: 'body', metatype: ProcessingParametersDto, data: '' },
      ),
    ).resolves.toEqual({ effect: 'enhance' });
  });
});
