export const IMAGE_AI_PROVIDER = 'IMAGE_AI_PROVIDER';

export interface DetectionResult {
  label: string;
  confidence: number;
}

export interface ImageAiProvider {
  detectObjects(buffer: Buffer): Promise<DetectionResult[]>;
}
