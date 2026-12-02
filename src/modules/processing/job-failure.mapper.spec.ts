import { resolveJobFailureDetails } from './job-failure.mapper';

describe('resolveJobFailureDetails', () => {
  it('retorna ação específica para códigos conhecidos normalizando espaços e caixa', () => {
    const result = resolveJobFailureDetails(
      '  provider_timeout  ',
      'Tempo limite excedido no provedor',
    );

    expect(result).toEqual({
      failureReason: 'Tempo limite excedido no provedor',
      suggestedAction:
        'Aguarde alguns instantes e tente reprocessar novamente.',
    });
  });

  it('retorna ação de erro permanente quando o código é classificado como permanent', () => {
    const result = resolveJobFailureDetails(
      'AUTHORIZATION_FAILED',
      'Credencial inválida no provedor',
    );

    expect(result).toEqual({
      failureReason: 'Credencial inválida no provedor',
      suggestedAction:
        'Altere o modelo ou os parâmetros antes de reprocessar esta imagem.',
    });
  });

  it('usa mensagem padrão e ação genérica quando código e motivo estão ausentes ou vazios', () => {
    const fromNull = resolveJobFailureDetails(null, null);
    const fromBlank = resolveJobFailureDetails('UNKNOWN_ERR', '   ');

    expect(fromNull).toEqual({
      failureReason: 'O processamento da imagem falhou inesperadamente.',
      suggestedAction:
        'Tente reprocessar a imagem novamente ou selecione outros parâmetros.',
    });
    expect(fromBlank).toEqual(fromNull);
  });
});
