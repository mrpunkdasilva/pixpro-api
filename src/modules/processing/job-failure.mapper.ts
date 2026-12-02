import { classifyProcessingFailure } from './processing-retry.policy';

export interface JobFailureDetails {
  failureReason: string;
  suggestedAction: string;
}

const SUGGESTED_ACTIONS_BY_CODE: Readonly<Record<string, string>> = {
  PROVIDER_TIMEOUT: 'Aguarde alguns instantes e tente reprocessar novamente.',
  NETWORK_TIMEOUT: 'Aguarde alguns instantes e tente reprocessar novamente.',
  SERVICE_UNAVAILABLE:
    'O serviço de IA está temporariamente indisponível. Tente novamente em breve.',
  RATE_LIMITED:
    'Limite de requisições atingido. Aguarde antes de tentar novamente.',
  UNSUPPORTED_FORMAT:
    'Verifique o formato da imagem ou envie um arquivo JPG, PNG ou WebP válido.',
  INVALID_INPUT:
    'Revise os parâmetros informados e tente reprocessar com valores válidos.',
  VALIDATION_ERROR: 'Ajuste os parâmetros do modelo antes de tentar novamente.',
  UNSUPPORTED_MODEL:
    'Selecione outro modelo de IA disponível e tente novamente.',
};

export function resolveJobFailureDetails(
  failureCode?: string | null,
  failureReason?: string | null,
): JobFailureDetails {
  const normalizedCode =
    failureCode?.trim().toUpperCase() ?? 'PROCESSING_FAILED';
  const resolvedReason =
    failureReason?.trim() ||
    'O processamento da imagem falhou inesperadamente.';

  const explicitAction = SUGGESTED_ACTIONS_BY_CODE[normalizedCode];
  if (explicitAction) {
    return {
      failureReason: resolvedReason,
      suggestedAction: explicitAction,
    };
  }

  const classified = classifyProcessingFailure({
    code: normalizedCode,
    message: resolvedReason,
    stage: 'image-processing',
  });

  if (classified.type === 'permanent') {
    return {
      failureReason: resolvedReason,
      suggestedAction:
        'Altere o modelo ou os parâmetros antes de reprocessar esta imagem.',
    };
  }

  return {
    failureReason: resolvedReason,
    suggestedAction:
      'Tente reprocessar a imagem novamente ou selecione outros parâmetros.',
  };
}
