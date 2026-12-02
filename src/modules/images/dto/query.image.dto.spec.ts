import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ImageAiStatus } from '../enums/image-ai-status.enum';
import { ImageStatus } from '../enums/image.status.enum';
import { QueryImageDto } from './query.image.dto';

// Mesmo modo do ValidationPipe global: query params chegam como strings.
const validateQuery = async (query: Record<string, string>) => {
  const dto = plainToInstance(QueryImageDto, query, {
    enableImplicitConversion: true,
  });
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property);
};

describe('QueryImageDto', () => {
  it('aceita todos os filtros e a ordenação combinados', async () => {
    await expect(
      validateQuery({
        status: ImageStatus.DONE,
        aiStatus: ImageAiStatus.FAILED,
        uploadedFrom: '2026-11-01',
        uploadedTo: '2026-11-30T23:59:59.000Z',
        effect: 'enhance',
        sortBy: 'size',
        order: 'asc',
        page: '2',
        limit: '20',
      }),
    ).resolves.toEqual([]);
  });

  it.each(['name', 'createdAt', 'size'])('aceita sortBy=%s', async (sortBy) => {
    await expect(validateQuery({ sortBy })).resolves.toEqual([]);
  });

  it.each([
    ['sortBy', { sortBy: 'sizeBytes' }],
    ['sortBy', { sortBy: 'position' }],
    ['order', { order: 'up' }],
    ['status', { status: 'DELETED' }],
    ['aiStatus', { aiStatus: 'RUNNING' }],
    ['uploadedFrom', { uploadedFrom: 'ontem' }],
    ['uploadedTo', { uploadedTo: '2026-02-30' }],
    ['effect', { effect: 'unknown' }],
    ['limit', { limit: '101' }],
    ['projectId', { projectId: 'invalido' }],
  ])('rejeita %s inválido', async (field, query) => {
    await expect(validateQuery(query)).resolves.toEqual([field]);
  });

  it('informa os valores aceitos quando sortBy é inválido', async () => {
    const dto = plainToInstance(QueryImageDto, { sortBy: 'owner' });
    const [error] = await validate(dto);

    expect(error.constraints).toEqual({
      isIn: 'sortBy deve ser um destes valores: name, createdAt, size',
    });
  });

  it('rejeita intervalo com fim anterior ao início', async () => {
    const dto = plainToInstance(QueryImageDto, {
      uploadedFrom: '2026-11-10',
      uploadedTo: '2026-11-09',
    });
    const [error] = await validate(dto);

    expect(error.property).toBe('uploadedTo');
    expect(error.constraints).toEqual({
      isNotBefore: 'uploadedTo não pode ser anterior a uploadedFrom',
    });
  });

  it('aceita intervalo de um único dia', async () => {
    await expect(
      validateQuery({ uploadedFrom: '2026-11-10', uploadedTo: '2026-11-10' }),
    ).resolves.toEqual([]);
  });

  it('aceita fim de dia quando uploadedFrom tem hora e uploadedTo é só data', async () => {
    await expect(
      validateQuery({
        uploadedFrom: '2026-11-10T23:00:00.000Z',
        uploadedTo: '2026-11-10',
      }),
    ).resolves.toEqual([]);
  });

  it('aceita projectId com ObjectId válido', async () => {
    await expect(
      validateQuery({ projectId: '507f1f77bcf86cd799439011' }),
    ).resolves.toEqual([]);
  });

  it('rejeita parâmetros desconhecidos', async () => {
    await expect(validateQuery({ sort: 'name' })).resolves.toEqual(['sort']);
  });
});
