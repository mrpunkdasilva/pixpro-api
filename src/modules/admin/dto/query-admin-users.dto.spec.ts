import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  QueryAdminUserAuditDto,
  QueryAdminUsersDto,
} from './query-admin-users.dto';

const validateQuery = async (query: Record<string, string>) => {
  const dto = plainToInstance(QueryAdminUsersDto, query, {
    enableImplicitConversion: true,
  });
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property);
};

describe('QueryAdminUsersDto', () => {
  it('applies pagination defaults and accepts valid filters', async () => {
    const dto = plainToInstance(
      QueryAdminUsersDto,
      {
        search: 'maria',
        role: 'ADMIN',
        status: 'ACTIVE',
        page: '2',
        limit: '20',
      },
      { enableImplicitConversion: true },
    );

    expect(dto).toMatchObject({
      search: 'maria',
      role: 'ADMIN',
      status: 'ACTIVE',
      page: 2,
      limit: 20,
    });
    expect(
      await validateQuery({ search: 'maria', role: 'ADMIN', status: 'ACTIVE' }),
    ).toEqual([]);
  });

  it('rejects invalid roles, statuses, pagination and unknown fields', async () => {
    expect(await validateQuery({ role: 'OWNER' })).toContain('role');
    expect(await validateQuery({ status: 'SUSPENDED' })).toContain('status');
    expect(await validateQuery({ page: '0' })).toContain('page');
    expect(await validateQuery({ limit: '101' })).toContain('limit');
    expect(await validateQuery({ roles: 'ADMIN' })).toContain('roles');
  });

  it('validates the audit history pagination', async () => {
    const dto = plainToInstance(
      QueryAdminUserAuditDto,
      { page: '3', limit: '5' },
      { enableImplicitConversion: true },
    );

    expect(dto).toMatchObject({ page: 3, limit: 5 });
    expect(
      await validate(
        plainToInstance(QueryAdminUserAuditDto, { page: 0, limit: 101 }),
      ),
    ).toHaveLength(2);
  });
});
