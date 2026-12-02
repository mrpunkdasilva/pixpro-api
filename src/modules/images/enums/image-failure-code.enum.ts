// Motivo legível por máquina para os estados FAILED e EXPIRED. O front-end usa
// o código para escolher a mensagem e decidir se oferece "tentar novamente".
export enum ImageFailureCode {
  // O objeto não apareceu no storage dentro do prazo esperado após o upload.
  UPLOAD_MISSING = 'UPLOAD_MISSING',
  // O pipeline de processamento falhou; o original continua no storage.
  PROCESSING_FAILED = 'PROCESSING_FAILED',
  // O storage avisou (webhook) que o objeto original foi removido.
  OBJECT_DELETED = 'OBJECT_DELETED',
  // A limpeza de abandonados expirou a imagem e removeu os objetos.
  ABANDONED = 'ABANDONED',
}

export const IMAGE_FAILURE_MESSAGES: Readonly<
  Record<ImageFailureCode, string>
> = {
  [ImageFailureCode.UPLOAD_MISSING]:
    'O arquivo não foi encontrado no storage após o upload. Envie a imagem novamente.',
  [ImageFailureCode.PROCESSING_FAILED]: 'Falha ao processar a imagem.',
  [ImageFailureCode.OBJECT_DELETED]:
    'O arquivo foi removido do storage pela limpeza de objetos abandonados.',
  [ImageFailureCode.ABANDONED]:
    'A imagem expirou: ficou com falha sem nova tentativa e o arquivo foi removido do storage.',
};
