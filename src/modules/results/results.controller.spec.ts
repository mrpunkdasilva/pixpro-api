import { HttpStatus } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { Role } from '../users/enums/role.enum';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { ResultsController } from './results.controller';
import { ResultsService } from './results.service';

const USER: AuthUser = {
  id: 'user-1',
  email: 'user@example.com',
  roles: [Role.USER],
  tokenVersion: 0,
};

describe('ResultsController', () => {
  let controller: ResultsController;
  const service = { getResult: jest.fn() };
  const response = { status: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      controllers: [ResultsController],
      providers: [{ provide: ResultsService, useValue: service }],
    }).compile();
    controller = module.get(ResultsController);
  });

  it('sets 200 and returns the completed result', async () => {
    const body = { status: 'completed', imageId: 'img-1' };
    service.getResult.mockResolvedValue({
      statusCode: HttpStatus.OK,
      body,
    });

    await expect(
      controller.getResult('img-1', USER, response as never),
    ).resolves.toBe(body);
    expect(service.getResult).toHaveBeenCalledWith('img-1', USER);
    expect(response.status).toHaveBeenCalledWith(200);
  });

  it('sets 202 while processing', async () => {
    const body = { status: 'running', imageId: 'img-1' };
    service.getResult.mockResolvedValue({
      statusCode: HttpStatus.ACCEPTED,
      body,
    });

    await expect(
      controller.getResult('img-1', USER, response as never),
    ).resolves.toBe(body);
    expect(response.status).toHaveBeenCalledWith(202);
  });
});
