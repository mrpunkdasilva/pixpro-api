import { Injectable } from '@nestjs/common';
import {
  AiModelCatalogueService,
  AiOperation,
  AiParameterSchema,
  AiParameterValue,
  ConfiguredAiModel,
} from '../../processing/ai/ai-model-catalogue.service';
import {
  EffectiveAiConfig,
  EffectiveAiConfigSource,
  ProjectAiConfig,
} from './effective-ai-config';

export interface ConfigValidationError {
  field: string;
  reason: string;
}

export interface EffectiveResolutionInput {
  modelId?: string | null;
  parameters?: Record<string, unknown>;
  project?: ProjectAiConfig;
  operation?: AiOperation;
  source?: 'request' | 'project';
  ignoreProject?: boolean;
  ignoreProjectParameters?: boolean;
}

export interface EffectiveResolution {
  effective: EffectiveAiConfig;
  defaults: Record<string, unknown>;
  overrides: Record<string, unknown>;
  errors: ConfigValidationError[];
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

@Injectable()
export class ParameterValidatorService {
  constructor(private readonly catalogue: AiModelCatalogueService) {}

  resolveEffective(input: EffectiveResolutionInput): EffectiveResolution {
    const errors: ConfigValidationError[] = [];
    const source = input.source ?? 'request';
    const stored: ProjectAiConfig =
      input.ignoreProject || !input.project
        ? { modelId: null, parameters: {} }
        : {
            modelId: input.project.modelId ?? null,
            parameters: asRecord(input.project.parameters),
          };
    const storedModelId =
      typeof stored.modelId === 'string' && stored.modelId.trim()
        ? stored.modelId
        : null;
    const explicitModelId =
      input.modelId !== undefined && input.modelId !== null
        ? input.modelId.trim()
        : null;
    const modelIdCleared = input.modelId === null;
    let model: ConfiguredAiModel | undefined;
    let modelSource: EffectiveAiConfigSource = 'catalogue';

    if (explicitModelId) {
      model = this.catalogue.find(explicitModelId);
      modelSource = source;
      if (!model) {
        errors.push({ field: 'modelId', reason: 'Modelo de IA desconhecido.' });
      }
    } else if (storedModelId && !modelIdCleared) {
      model = this.catalogue.find(storedModelId);
      modelSource = 'project';
      if (!model) {
        errors.push({ field: 'modelId', reason: 'Modelo de IA desconhecido.' });
      }
    }

    if (!model) {
      model = input.operation
        ? this.catalogue.findForOperation(input.operation)
        : this.catalogue.findDefault();
      modelSource = 'catalogue';
      if (!model && input.operation) {
        errors.push({
          field: 'effects',
          reason: `Nenhum modelo configurado para ${input.operation}.`,
        });
      } else if (!model && !input.operation && source === 'project') {
        errors.push({
          field: 'modelId',
          reason: 'Nenhum modelo configurado no catálogo.',
        });
      }
    }

    const schema = model ? this.catalogue.schemaFor(model.id) : {};
    const defaults = Object.fromEntries(
      Object.entries(schema).map(([name, parameter]) => [
        name,
        parameter.default,
      ]),
    );
    const provided =
      input.parameters === undefined ? undefined : asRecord(input.parameters);
    const storedParameters = input.ignoreProjectParameters
      ? {}
      : asRecord(stored.parameters);
    const overrides = { ...storedParameters, ...(provided ?? {}) };
    const parameterSources: Record<string, EffectiveAiConfigSource> = {};

    for (const name of Object.keys(schema)) {
      parameterSources[name] = 'catalogue';
    }

    for (const name of Object.keys(overrides)) {
      if (source === 'project') {
        parameterSources[name] = 'project';
      } else if (
        provided &&
        Object.prototype.hasOwnProperty.call(provided, name)
      ) {
        parameterSources[name] = 'request';
      } else if (Object.prototype.hasOwnProperty.call(storedParameters, name)) {
        parameterSources[name] = 'project';
      }
    }

    for (const [name, value] of Object.entries(overrides)) {
      if (!Object.prototype.hasOwnProperty.call(schema, name)) {
        errors.push({
          field: `parameters.${name}`,
          reason: `Parâmetro desconhecido para o modelo ${model?.id ?? 'selecionado'}.`,
        });
        continue;
      }
      const reason = this.validateValue(schema[name], value);
      if (reason) {
        errors.push({ field: `parameters.${name}`, reason });
      }
    }

    const parameters = Object.fromEntries(
      Object.entries(schema).map(([name, parameter]) => [
        name,
        Object.prototype.hasOwnProperty.call(overrides, name)
          ? (overrides[name] as AiParameterValue)
          : parameter.default,
      ]),
    ) as Record<string, string | number | boolean>;

    return {
      effective: {
        modelId: model?.id ?? null,
        name: model?.name ?? null,
        provider: model?.provider ?? null,
        operation: model?.operation ?? null,
        parameters,
        sources: { modelId: modelSource, parameters: parameterSources },
        resolvedAt: new Date().toISOString(),
      },
      defaults,
      overrides,
      errors,
    };
  }

  validateValue(parameter: AiParameterSchema, value: unknown): string | null {
    if (parameter.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return 'Deve ser um número.';
      }
      if (parameter.min !== undefined && value < parameter.min) {
        return `Deve ser maior ou igual a ${parameter.min}.`;
      }
      if (parameter.max !== undefined && value > parameter.max) {
        return `Deve ser menor ou igual a ${parameter.max}.`;
      }
      return null;
    }

    if (parameter.type === 'select') {
      const allowed = parameter.enum ?? [];
      if (!allowed.some((entry) => entry === value)) {
        return `Valor inválido. Use um de: ${allowed.join(', ')}.`;
      }
      return null;
    }

    if (typeof value !== 'boolean') {
      return 'Deve ser verdadeiro ou falso.';
    }
    return null;
  }
}
