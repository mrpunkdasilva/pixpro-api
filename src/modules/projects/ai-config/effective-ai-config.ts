export type EffectiveAiConfigSource = 'catalogue' | 'project' | 'request';

export interface EffectiveAiConfig {
  modelId: string | null;
  name: string | null;
  provider: string | null;
  operation: 'detect-objects' | 'remove-background' | 'upscale' | null;
  parameters: Record<string, string | number | boolean>;
  sources: {
    modelId: EffectiveAiConfigSource;
    parameters: Record<string, EffectiveAiConfigSource>;
  };
  resolvedAt: string;
}

export interface ProjectAiConfig {
  modelId: string | null;
  parameters: Record<string, unknown>;
}
