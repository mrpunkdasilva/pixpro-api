import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { QueryAdminMetricsDto } from './query-admin-metrics.dto';

const validateQuery = async (query: Record<string, string>) => {
  const dto = plainToInstance(QueryAdminMetricsDto, query, {
    enableImplicitConversion: true,
  });
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property);
};

describe('QueryAdminMetricsDto', () => {
  it('defaults to 30 days', async () => {
    const dto = plainToInstance(QueryAdminMetricsDto, {});

    expect(dto.period).toBe(30);
    await expect(validateQuery({})).resolves.toEqual([]);
  });

  it.each(['7', '30', '90'])('accepts period=%s', async (period) => {
    await expect(validateQuery({ period })).resolves.toEqual([]);
  });

  it.each(['0', '31', 'abc', '7.5'])('rejects period=%s', async (period) => {
    await expect(validateQuery({ period })).resolves.toEqual(['period']);
  });

  it('rejects unknown query parameters', async () => {
    await expect(validateQuery({ from: '2026-11-01' })).resolves.toEqual([
      'from',
    ]);
  });
});
