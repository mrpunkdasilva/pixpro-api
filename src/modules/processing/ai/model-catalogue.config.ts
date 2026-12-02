import type {
  AiOperation,
  AiParameterSchema,
  AiParameterValue,
} from './ai-model-catalogue.service';

export interface ModelParameterDefinition extends AiParameterSchema {
  key: string;
  step?: number;
}

export interface ModelCatalogueEntryConfig {
  id: string;
  name: string;
  provider: string;
  description: string;
  operation: AiOperation;
  endpoint: string;
  apiKeyEnv?: string;
  parameters: Record<string, ModelParameterDefinition>;
}

export type NormalizedParameterValue = AiParameterValue;
