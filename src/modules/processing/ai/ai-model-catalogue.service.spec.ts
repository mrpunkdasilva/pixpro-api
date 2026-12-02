import { ConfigService } from '@nestjs/config';
import { AiModelCatalogueService } from './ai-model-catalogue.service';

describe('AiModelCatalogueService', () => {
  const model = {
    id: 'mdl_84f2',
    name: 'Rápido',
    provider: 'PixPro',
    description: 'Menor latência',
    endpoint: 'https://ai.example.test/detect',
    apiKeyEnv: 'AI_TOKEN',
  };
  const create = (models: unknown) =>
    new AiModelCatalogueService(
      new ConfigService({
        AI_MODEL_CATALOGUE: JSON.stringify(models),
      }),
    );

  it('mantém endereço e referência ao token fora do catálogo público', () => {
    const catalogue = create([model]);
    expect(catalogue.list()).toEqual([
      {
        id: model.id,
        name: model.name,
        provider: model.provider,
        description: model.description,
        operation: 'detect-objects',
        parameters: {},
      },
    ]);
    expect(catalogue.require(model.id)).toEqual({
      ...model,
      operation: 'detect-objects',
      parameters: {},
    });
    expect(() => catalogue.require(model.provider)).toThrow(
      'Modelo de IA desconhecido',
    );
  });

  it('expõe o esquema de parâmetros e o modelo padrão do catálogo', () => {
    const parameters = {
      confidence: {
        type: 'number',
        default: 0.5,
        min: 0,
        max: 1,
        description: 'Confiança mínima',
        unit: '%',
      },
      mode: {
        type: 'select',
        default: 'fast',
        enum: ['fast', 'accurate'],
        description: 'Modo de inferência',
      },
      sharpen: {
        type: 'boolean',
        default: false,
        description: 'Aplica nitidez',
      },
    };
    const catalogue = create([{ ...model, parameters }]);
    expect(catalogue.list()[0].parameters).toEqual(parameters);
    expect(catalogue.schemaFor(model.id)).toEqual(parameters);
    expect(catalogue.schemaFor('unknown')).toEqual({});
    expect(catalogue.defaultModel().id).toBe(model.id);
    expect(catalogue.find('unknown')).toBeUndefined();
  });

  it('aceita um catálogo vazio e falha ao pedir o modelo padrão', () => {
    const catalogue = create([]);
    expect(catalogue.list()).toEqual([]);
    expect(catalogue.findDefault()).toBeUndefined();
    expect(() => catalogue.defaultModel()).toThrow(
      'Nenhum modelo configurado no catálogo',
    );
  });

  it('rejeita identificadores duplicados e URLs inválidas', () => {
    expect(() => create([model, model])).toThrow('AI_MODEL_CATALOGUE inválido');
    expect(() => create([{ ...model, endpoint: 'file:///invalid' }])).toThrow(
      'AI_MODEL_CATALOGUE inválido',
    );
  });

  it.each([
    [
      {
        type: 'number',
        default: 2,
        min: 0,
        max: 1,
        description: 'Fora do intervalo',
      },
      'default de number deve ser <= max',
    ],
    [
      {
        type: 'select',
        default: 'slow',
        enum: ['fast'],
        description: 'Fora do enum',
      },
      'default de select deve estar em enum',
    ],
    [
      { type: 'boolean', default: 'true', description: 'Não booleano' },
      'default de boolean deve ser booleano',
    ],
    [
      { type: 'select', default: 'fast', description: 'Sem enum' },
      'select exige enum não vazio',
    ],
  ])('rejeita esquema de parâmetro inválido (%j)', (parameter, reason) => {
    expect(() =>
      create([{ ...model, parameters: { threshold: parameter } }]),
    ).toThrow(reason);
  });

  it('normaliza defaults e rejeita out-of-range, chave desconhecida e modelo desconhecido', () => {
    const catalogue = create([
      {
        ...model,
        parameters: {
          confidence: {
            type: 'number',
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.1,
            description: 'Confiança mínima',
          },
        },
      },
    ]);

    expect(catalogue.validateParameters(model.id, {})).toEqual({
      confidence: 0.5,
    });
    expect(catalogue.validateParameters(model.id, { confidence: 0.8 })).toEqual(
      {
        confidence: 0.8,
      },
    );
    expect(() =>
      catalogue.validateParameters(model.id, { confidence: 1.1 }),
    ).toThrow(expect.objectContaining({ status: 400 }));
    expect(() =>
      catalogue.validateParameters(model.id, { extra: true }),
    ).toThrow(expect.objectContaining({ status: 422 }));
    expect(() => catalogue.validateParameters('mdl_missing', {})).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });
});
