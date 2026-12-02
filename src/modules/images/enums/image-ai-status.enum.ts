// Estado da etapa de IA (detecção de objetos), independente do status geral
// do processamento: uma imagem pode estar DONE sem ter pedido a etapa de IA.
export enum ImageAiStatus {
  NOT_REQUESTED = 'NOT_REQUESTED',
  PENDING = 'PENDING',
  DONE = 'DONE',
  FAILED = 'FAILED',
}
