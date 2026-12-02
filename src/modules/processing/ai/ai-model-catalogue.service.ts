import {
  BadRequestException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import Joi from 'joi';

export const AI_OPERATIONS = [
  'detect-objects',
  'remove-background',
  'upscale',
] as const;
export type AiOperation = (typeof AI_OPERATIONS)[number];

export const AI_PARAMETER_TYPES = ['number', 'select', 'boolean'] as const;
export type AiParameterType = (typeof AI_PARAMETER_TYPES)[number];
export type AiParameterValue = string | number | boolean;

export interface AiParameterSchema {
  type: AiParameterType;
  default: AiParameterValue;
  min?: number;
  max?: number;
  step?: number;
  enum?: AiParameterValue[];
  description: string;
  unit?: string;
}

export class AiParameterDto implements AiParameterSchema {
  @ApiProperty({ enum: AI_PARAMETER_TYPES, example: 'number' })
  type!: AiParameterType;

  @ApiProperty({
    example: 0.5,
    oneOf: [{ type: 'number' }, { type: 'string' }, { type: 'boolean' }],
  })
  default!: AiParameterValue;

  @ApiPropertyOptional({ example: 0 })
  min?: number;

  @ApiPropertyOptional({ example: 1 })
  max?: number;

  @ApiPropertyOptional({ example: 0.1 })
  step?: number;

  @ApiPropertyOptional({ example: [2, 4] })
  enum?: AiParameterValue[];

  @ApiProperty({ example: 'Confiança mínima para aceitar uma detecção.' })
  description!: string;

  @ApiPropertyOptional({ example: '%' })
  unit?: string;
}

export class AiModelDto {
  @ApiProperty({ example: 'mdl_84f2' })
  id!: string;

  @ApiProperty({ example: 'Detecção rápida' })
  name!: string;

  @ApiProperty({ example: 'PixPro' })
  provider!: string;

  @ApiProperty({ example: 'Prioriza menor tempo de inferência.' })
  description!: string;

  @ApiProperty({ enum: AI_OPERATIONS })
  operation!: AiOperation;

  @ApiProperty({
    description: 'Esquema dos parâmetros aceitos pelo modelo.',
    type: 'object',
    additionalProperties: { $ref: getSchemaPath(AiParameterDto) },
    example: {
      confidence: {
        type: 'number',
        default: 0.5,
        min: 0,
        max: 1,
        description: 'Confiança mínima para aceitar uma detecção.',
      },
    },
  })
  parameters!: Record<string, AiParameterDto>;
}

export interface ConfiguredAiModel extends AiModelDto {
  endpoint: string;
  apiKeyEnv?: string;
  parameters: Record<string, AiParameterSchema>;
}

const parameterValueSchema = Joi.alternatives().try(
  Joi.number().strict(),
  Joi.string(),
  Joi.boolean().strict(),
);

const aiParameterSchema = Joi.object({
  type: Joi.string()
    .valid(...AI_PARAMETER_TYPES)
    .required(),
  default: parameterValueSchema.required(),
  min: Joi.number().strict(),
  max: Joi.number().strict(),
  step: Joi.number().strict().positive(),
  enum: Joi.array().items(parameterValueSchema).min(1),
  description: Joi.string().trim().min(1).required(),
  unit: Joi.string().trim().min(1),
}).custom((value: AiParameterSchema, helpers) => {
  const { type, default: defaultValue, min, max, step, enum: allowed } = value;

  if (type === 'number') {
    if (typeof defaultValue !== 'number' || !Number.isFinite(defaultValue)) {
      return helpers.message({
        custom: 'default de number deve ser numérico.',
      });
    }
    if (min !== undefined && max !== undefined && min > max) {
      return helpers.message({ custom: 'min não pode ser maior que max.' });
    }
    if (min !== undefined && defaultValue < min) {
      return helpers.message({ custom: 'default de number deve ser >= min.' });
    }
    if (max !== undefined && defaultValue > max) {
      return helpers.message({ custom: 'default de number deve ser <= max.' });
    }
    if (allowed !== undefined) {
      return helpers.message({ custom: 'number não aceita enum.' });
    }
    return value;
  }

  if (type === 'select') {
    if (!allowed || allowed.length === 0) {
      return helpers.message({ custom: 'select exige enum não vazio.' });
    }
    if (!allowed.some((entry) => entry === defaultValue)) {
      return helpers.message({
        custom: 'default de select deve estar em enum.',
      });
    }
    if (min !== undefined || max !== undefined) {
      return helpers.message({ custom: 'select não aceita min/max.' });
    }
    if (step !== undefined) {
      return helpers.message({ custom: 'select não aceita step.' });
    }
    return value;
  }

  if (typeof defaultValue !== 'boolean') {
    return helpers.message({ custom: 'default de boolean deve ser booleano.' });
  }
  if (
    min !== undefined ||
    max !== undefined ||
    step !== undefined ||
    allowed !== undefined
  ) {
    return helpers.message({ custom: 'boolean não aceita min/max/enum.' });
  }
  return value;
});

const catalogueSchema = Joi.array()
  .unique('id')
  .items(
    Joi.object({
      id: Joi.string().trim().min(1).max(120).required(),
      name: Joi.string().trim().min(1).required(),
      provider: Joi.string().trim().min(1).required(),
      description: Joi.string().trim().min(1).required(),
      operation: Joi.string()
        .valid(...AI_OPERATIONS)
        .default('detect-objects'),
      endpoint: Joi.string()
        .uri({ scheme: ['http', 'https'] })
        .required(),
      apiKeyEnv: Joi.string().pattern(/^[A-Z_][A-Z0-9_]*$/),
      parameters: Joi.object()
        .pattern(/^[A-Za-z][A-Za-z0-9_.-]{0,119}$/, aiParameterSchema)
        .default({}),
    }),
  );

@Injectable()
export class AiModelCatalogueService {
  private readonly models: Map<string, ConfiguredAiModel>;

  constructor(config: ConfigService) {
    const raw = config.get<string>('AI_MODEL_CATALOGUE', '[]');
    const parsed: unknown = JSON.parse(raw);
    const { error, value } = catalogueSchema.validate(parsed);
    if (error) throw new Error(`AI_MODEL_CATALOGUE inválido: ${error.message}`);
    this.models = new Map(
      (value as ConfiguredAiModel[]).map((model) => [model.id, model]),
    );
  }

  list(): AiModelDto[] {
    return Array.from(
      this.models.values(),
      ({ id, name, provider, description, operation, parameters }) => ({
        id,
        name,
        provider,
        description,
        operation,
        parameters: { ...parameters },
      }),
    );
  }

  forOperation(operation: AiOperation): ConfiguredAiModel {
    const model = this.findForOperation(operation);
    if (!model) {
      const reason = `Nenhum modelo configurado para ${operation}.`;
      throw new BadRequestException({
        message: reason,
        errors: [{ field: 'effects', reason }],
      });
    }
    return model;
  }

  findDefault(): ConfiguredAiModel | undefined {
    return Array.from(this.models.values())[0];
  }

  defaultModel(): ConfiguredAiModel {
    const model = this.findDefault();
    if (!model) {
      const reason = 'Nenhum modelo configurado no catálogo.';
      throw new BadRequestException({
        message: reason,
        errors: [{ field: 'modelId', reason }],
      });
    }
    return model;
  }

  find(id: string): ConfiguredAiModel | undefined {
    return this.models.get(id);
  }

  findForOperation(operation: AiOperation): ConfiguredAiModel | undefined {
    return Array.from(this.models.values()).find(
      (candidate) => candidate.operation === operation,
    );
  }

  schemaFor(id: string): Record<string, AiParameterSchema> {
    return this.models.get(id)?.parameters ?? {};
  }

  require(id: string): ConfiguredAiModel {
    const model = this.find(id);
    if (!model) {
      const reason = 'Modelo de IA desconhecido.';
      throw new BadRequestException({
        message: reason,
        errors: [{ field: 'modelId', reason }],
      });
    }
    return model;
  }

  resolveOrThrow(id: string): ConfiguredAiModel {
    return this.require(id);
  }

  validateParameters(
    modelId: string,
    parameters: Record<string, unknown> = {},
  ): Record<string, AiParameterValue> {
    const model = this.find(modelId);
    if (!model) {
      throw new BadRequestException({
        message: 'Modelo de IA desconhecido.',
        errors: [{ field: 'model', reason: 'Modelo de IA desconhecido.' }],
      });
    }

    const unknownKeys = Object.keys(parameters).filter(
      (key) => !Object.prototype.hasOwnProperty.call(model.parameters, key),
    );
    if (unknownKeys.length > 0) {
      throw new UnprocessableEntityException({
        message: 'Parâmetros desconhecidos para o modelo selecionado.',
        errors: unknownKeys.map((key) => ({
          field: `parameters.${key}`,
          reason: `Parâmetro desconhecido para o modelo ${model.id}.`,
        })),
      });
    }

    const normalized: Record<string, AiParameterValue> = {};
    const errors: Array<{ field: string; reason: string }> = [];

    for (const [key, definition] of Object.entries(model.parameters)) {
      const value = Object.prototype.hasOwnProperty.call(parameters, key)
        ? parameters[key]
        : definition.default;

      if (definition.type === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          errors.push({
            field: `parameters.${key}`,
            reason: 'Deve ser um número.',
          });
          continue;
        }
        if (definition.min !== undefined && value < definition.min) {
          errors.push({
            field: `parameters.${key}`,
            reason: `Deve ser maior ou igual a ${definition.min}.`,
          });
          continue;
        }
        if (definition.max !== undefined && value > definition.max) {
          errors.push({
            field: `parameters.${key}`,
            reason: `Deve ser menor ou igual a ${definition.max}.`,
          });
          continue;
        }
        normalized[key] = value;
        continue;
      }

      if (definition.type === 'select') {
        if (!(definition.enum ?? []).some((entry) => entry === value)) {
          errors.push({
            field: `parameters.${key}`,
            reason: `Valor inválido. Use um de: ${(definition.enum ?? []).join(
              ', ',
            )}.`,
          });
          continue;
        }
        normalized[key] = value as AiParameterValue;
        continue;
      }

      if (typeof value !== 'boolean') {
        errors.push({
          field: `parameters.${key}`,
          reason: 'Deve ser verdadeiro ou falso.',
        });
        continue;
      }
      normalized[key] = value;
    }

    if (errors.length > 0) {
      throw new BadRequestException({
        message: 'Configuração de IA inválida.',
        errors,
      });
    }
    return normalized;
  }
}
