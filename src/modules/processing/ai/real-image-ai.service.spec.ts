import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { RealImageAiService } from './real-image-ai.service';
import { CircuitBreakerRegistry } from '../circuit-breaker';

describe('RealImageAiService', () => {
  let service: RealImageAiService;
  let configServiceMock: { get: jest.Mock; getOrThrow: jest.Mock };
  let registryMock: { execute: jest.Mock };

  beforeEach(async () => {
    configServiceMock = {
      get: jest.fn().mockReturnValue('http://fake-api.com'),
      getOrThrow: jest.fn().mockReturnValue('provider-token'),
    };

    registryMock = {
      execute: jest.fn().mockImplementation(async (key, fn) => fn()),
    };

    // Mock global do fetch (Node 20+)
    global.fetch = jest.fn() as jest.Mock;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RealImageAiService,
        { provide: ConfigService, useValue: configServiceMock },
        { provide: CircuitBreakerRegistry, useValue: registryMock },
      ],
    }).compile();

    service = module.get<RealImageAiService>(RealImageAiService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('deve retornar array vazio se a URL da API não estiver configurada', async () => {
    // Força a variável de ambiente a voltar vazia
    configServiceMock.get.mockReturnValueOnce('');

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RealImageAiService,
        { provide: ConfigService, useValue: configServiceMock },
        { provide: CircuitBreakerRegistry, useValue: registryMock },
      ],
    }).compile();
    const emptyService = module.get<RealImageAiService>(RealImageAiService);

    const result = await emptyService.detectObjects(Buffer.from('img'));
    expect(result).toEqual([]);
  });

  it('deve lançar erro se a resposta da API não for OK (status 200)', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      statusText: 'Internal Server Error',
      status: 500,
    });

    await expect(service.detectObjects(Buffer.from('img'))).rejects.toThrow(
      'Erro na API de IA',
    );
  });

  it('deve extrair as predições mapeando diferentes formatos de chave (className/label)', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: jest.fn().mockResolvedValue({
        predictions: [
          { className: 'Cat', probability: 0.99 }, // Formato 1
          { label: 'Dog', confidence: 0.88 }, // Formato 2
        ],
      }),
    });

    const result = await service.detectObjects(Buffer.from('img'));
    expect(result).toHaveLength(2);
    expect(result[0].label).toBe('Cat');
    expect(result[0].confidence).toBe(0.99);
    expect(result[1].label).toBe('Dog');
    expect(result[1].confidence).toBe(0.88);
  });

  it('usa o endpoint, o token e o circuito do modelo selecionado', async () => {
    jest.mocked(global.fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          predictions: [{ label: 'Cat', probability: 0 }],
        }),
      ),
    );
    const model = {
      id: 'mdl_84f2',
      name: 'Fast',
      provider: 'PixPro',
      description: 'Low latency',
      operation: 'detect-objects' as const,
      endpoint: 'https://models.example.test/fast',
      apiKeyEnv: 'FAST_MODEL_KEY',
      parameters: {},
    };
    const parameters = { confidence: 0.8 };
    const result = await service.detectObjects(
      Buffer.from('img'),
      model,
      parameters,
    );
    expect(configServiceMock.getOrThrow).toHaveBeenCalledWith('FAST_MODEL_KEY');
    expect(registryMock.execute).toHaveBeenCalledWith(
      'image-ai-provider:mdl_84f2',
      expect.any(Function),
    );
    expect(global.fetch).toHaveBeenCalledWith(
      model.endpoint,
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-PixPro-Parameters': '{"confidence":0.8}',
          Authorization: 'Bearer provider-token',
        },
      }),
    );
    expect(result).toEqual([{ label: 'Cat', confidence: 0 }]);
  });
  it.each([
    [408, 'PROVIDER_TIMEOUT'],
    [429, 'RATE_LIMITED'],
    [503, 'SERVICE_UNAVAILABLE'],
    [400, 'INVALID_INPUT'],
    [415, 'INVALID_INPUT'],
    [422, 'INVALID_INPUT'],
    [403, 'PROVIDER_REJECTED'],
  ])('classifica HTTP %s do provedor como %s', async (status, code) => {
    jest
      .mocked(global.fetch)
      .mockResolvedValueOnce(new Response(null, { status }));
    await expect(
      service.detectObjects(Buffer.from('img')),
    ).rejects.toMatchObject({ code });
  });

  it.each([
    [
      Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
      'PROVIDER_TIMEOUT',
    ],
    [new TypeError('fetch failed'), 'SERVICE_UNAVAILABLE'],
  ])('preserva a causa de falhas de transporte', async (cause, code) => {
    jest.mocked(global.fetch).mockRejectedValueOnce(cause);
    await expect(
      service.detectObjects(Buffer.from('img')),
    ).rejects.toMatchObject({ code, cause });
  });

  it('rejeita um resultado de imagem que não veio em PNG', async () => {
    jest.mocked(global.fetch).mockResolvedValueOnce(new Response('unexpected'));
    await expect(
      service.removeBackground(Buffer.from('img'), {
        id: 'local-cutout',
        name: 'Recorte',
        provider: 'Teste',
        description: 'Modelo local',
        operation: 'remove-background',
        endpoint: 'http://provider.test/cutout',
        parameters: {},
      }),
    ).rejects.toThrow('O provedor de imagem deve retornar PNG.');
  });
});
