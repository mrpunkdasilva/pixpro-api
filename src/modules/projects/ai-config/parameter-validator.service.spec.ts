import { ConfigService } from '@nestjs/config';
import { AiModelCatalogueService } from '../../processing/ai/ai-model-catalogue.service';
import { ParameterValidatorService } from './parameter-validator.service';

describe('ParameterValidatorService', () => {
  const catalogue = new AiModelCatalogueService(
    new ConfigService({
      AI_MODEL_CATALOGUE: JSON.stringify([
        {
          id: 'mdl_detect',
          name: 'Detector',
          provider: 'PixPro',
          description: 'Detector',
          endpoint: 'https://ai.example.test/detect',
          parameters: {
            confidence: {
              type: 'number',
              default: 0.5,
              min: 0,
              max: 1,
              description: 'Confiança mínima',
            },
            mode: {
              type: 'select',
              default: 'fast',
              enum: ['fast', 'accurate'],
              description: 'Modo',
            },
            sharpen: {
              type: 'boolean',
              default: false,
              description: 'Nitidez',
            },
          },
        },
        {
          id: 'mdl_upscale',
          name: 'Ampliação',
          provider: 'PixPro',
          description: 'Ampliação',
          operation: 'upscale',
          endpoint: 'https://ai.example.test/upscale',
          parameters: {
            scale: {
              type: 'number',
              default: 2,
              min: 2,
              max: 4,
              description: 'Fator',
            },
          },
        },
      ]),
    }),
  );
  const validator = new ParameterValidatorService(catalogue);

  it('aplica os defaults do catálogo quando nada é informado', () => {
    const result = validator.resolveEffective({});

    expect(result.errors).toEqual([]);
    expect(result.effective).toMatchObject({
      modelId: 'mdl_detect',
      name: 'Detector',
      provider: 'PixPro',
      operation: 'detect-objects',
      parameters: { confidence: 0.5, mode: 'fast', sharpen: false },
      sources: {
        modelId: 'catalogue',
        parameters: {
          confidence: 'catalogue',
          mode: 'catalogue',
          sharpen: 'catalogue',
        },
      },
    });
    expect(result.effective.resolvedAt).toEqual(expect.any(String));
    expect(result.defaults).toEqual({
      confidence: 0.5,
      mode: 'fast',
      sharpen: false,
    });
  });

  it('usa o primeiro modelo compatível com a operação', () => {
    const result = validator.resolveEffective({ operation: 'upscale' });

    expect(result.effective.modelId).toBe('mdl_upscale');
    expect(result.effective.parameters).toEqual({ scale: 2 });
    expect(result.errors).toEqual([]);
  });

  it('aplica precedência de request sobre o projeto e marca as origens', () => {
    const result = validator.resolveEffective({
      modelId: 'mdl_upscale',
      parameters: { scale: 3 },
      project: {
        modelId: 'mdl_detect',
        parameters: { scale: 4 },
      },
    });

    expect(result.errors).toEqual([]);
    expect(result.effective.modelId).toBe('mdl_upscale');
    expect(result.effective.parameters).toEqual({ scale: 3 });
    expect(result.effective.sources).toEqual({
      modelId: 'request',
      parameters: { scale: 'request' },
    });
  });

  it('mescla parâmetros do projeto com os do catálogo', () => {
    const result = validator.resolveEffective({
      project: { modelId: null, parameters: { sharpen: true } },
    });

    expect(result.effective.parameters).toEqual({
      confidence: 0.5,
      mode: 'fast',
      sharpen: true,
    });
    expect(result.effective.sources).toEqual({
      modelId: 'catalogue',
      parameters: {
        confidence: 'catalogue',
        mode: 'catalogue',
        sharpen: 'project',
      },
    });
  });

  it('trata valores enviados como futuros overrides de projeto', () => {
    const result = validator.resolveEffective({
      modelId: 'mdl_detect',
      parameters: { confidence: 0.9 },
      project: { modelId: 'mdl_detect', parameters: { sharpen: true } },
      source: 'project',
    });

    expect(result.errors).toEqual([]);
    expect(result.effective.parameters).toEqual({
      confidence: 0.9,
      mode: 'fast',
      sharpen: true,
    });
    expect(result.effective.sources.parameters).toEqual({
      confidence: 'project',
      mode: 'catalogue',
      sharpen: 'project',
    });
  });

  it('rejeita chaves herdadas do prototype como parâmetro desconhecido', () => {
    const parameters = Object.assign(Object.create({ mode: 'accurate' }), {
      toString: 'ignored',
    });
    const result = validator.resolveEffective({ parameters });

    expect(result.errors).toEqual([
      {
        field: 'parameters.toString',
        reason: 'Parâmetro desconhecido para o modelo mdl_detect.',
      },
    ]);
    expect(result.effective.parameters).toEqual({
      confidence: 0.5,
      mode: 'fast',
      sharpen: false,
    });
  });

  it('ignora apenas os parâmetros salvos quando solicitado', () => {
    const withStored = validator.resolveEffective({
      project: { modelId: 'mdl_detect', parameters: { confidence: 2 } },
    });
    const withoutStored = validator.resolveEffective({
      project: { modelId: 'mdl_detect', parameters: { confidence: 2 } },
      ignoreProjectParameters: true,
    });

    expect(withStored.errors).toEqual([
      {
        field: 'parameters.confidence',
        reason: 'Deve ser menor ou igual a 1.',
      },
    ]);
    expect(withoutStored.errors).toEqual([]);
    expect(withoutStored.effective.modelId).toBe('mdl_detect');
    expect(withoutStored.effective.parameters).toEqual({
      confidence: 0.5,
      mode: 'fast',
      sharpen: false,
    });
    expect(withoutStored.effective.sources).toEqual({
      modelId: 'project',
      parameters: {
        confidence: 'catalogue',
        mode: 'catalogue',
        sharpen: 'catalogue',
      },
    });
  });

  it('limpa modelo e parâmetros quando o scheduler envia null e mapa vazio', () => {
    const result = validator.resolveEffective({
      modelId: null,
      parameters: {},
      project: { modelId: 'mdl_upscale', parameters: {} },
      source: 'project',
    });

    expect(result.errors).toEqual([]);
    expect(result.effective.modelId).toBe('mdl_detect');
    expect(result.effective.parameters).toEqual({
      confidence: 0.5,
      mode: 'fast',
      sharpen: false,
    });
    expect(result.effective.sources.modelId).toBe('catalogue');
  });

  it('lista todos os erros de parâmetro e modelo', () => {
    const result = validator.resolveEffective({
      modelId: 'unknown',
      parameters: {
        confidence: 2,
        mode: 'slow',
        sharpen: 'sim',
        extra: 1,
      },
    });

    expect(result.errors).toEqual([
      { field: 'modelId', reason: 'Modelo de IA desconhecido.' },
      {
        field: 'parameters.confidence',
        reason: 'Deve ser menor ou igual a 1.',
      },
      {
        field: 'parameters.mode',
        reason: 'Valor inválido. Use um de: fast, accurate.',
      },
      { field: 'parameters.sharpen', reason: 'Deve ser verdadeiro ou falso.' },
      {
        field: 'parameters.extra',
        reason: 'Parâmetro desconhecido para o modelo mdl_detect.',
      },
    ]);
  });

  it('rejeita número abaixo do mínimo e fora do tipo', () => {
    const below = validator.resolveEffective({
      parameters: { confidence: -0.1 },
    });
    const wrongType = validator.resolveEffective({
      parameters: { confidence: '0.5' },
    });

    expect(below.errors).toEqual([
      {
        field: 'parameters.confidence',
        reason: 'Deve ser maior ou igual a 0.',
      },
    ]);
    expect(wrongType.errors).toEqual([
      { field: 'parameters.confidence', reason: 'Deve ser um número.' },
    ]);
  });

  it('reporta falta de modelo para a operação sem tocar no provider', () => {
    const empty = new ParameterValidatorService(
      new AiModelCatalogueService(
        new ConfigService({ AI_MODEL_CATALOGUE: '[]' }),
      ),
    );
    const result = empty.resolveEffective({ operation: 'remove-background' });

    expect(result.errors).toEqual([
      {
        field: 'effects',
        reason: 'Nenhum modelo configurado para remove-background.',
      },
    ]);
    expect(result.effective.modelId).toBeNull();
  });
});
