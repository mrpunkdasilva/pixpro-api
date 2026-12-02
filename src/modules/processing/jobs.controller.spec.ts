import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { Role } from '../users/enums/role.enum';
import { JobStatus } from './enums/job-status.enum';
import { JobsController } from './jobs.controller';
import type { JobsService } from './jobs.service';

describe('JobsController', () => {
  let controller: JobsController;
  let jobsService: {
    listJobs: jest.Mock;
    retry: jest.Mock;
  };

  const user: AuthUser = {
    id: '507f1f77bcf86cd799439011',
    email: 'photographer@pixpro.test',
    roles: [Role.USER],
    tokenVersion: 0,
  };
  beforeEach(() => {
    jobsService = {
      listJobs: jest.fn(),
      retry: jest.fn(),
    };
    controller = new JobsController(jobsService as unknown as JobsService);
  });

  it('delega list para jobsService.listJobs com query e usuário autenticado', async () => {
    const query = {
      page: 2,
      limit: 5,
      status: JobStatus.QUEUED,
      imageId: '507f1f77bcf86cd799439012',
    };
    const expected = {
      items: [],
      page: 2,
      limit: 5,
      total: 0,
      summary: { queued: 0, running: 0, completed: 0, failed: 0 },
    };
    jobsService.listJobs.mockResolvedValue(expected);

    const result = await controller.list(query, user);

    expect(jobsService.listJobs).toHaveBeenCalledWith(query, user);
    expect(result).toEqual(expected);
  });

  it('delega retry para jobsService.retry com id, dto e usuário autenticado', async () => {
    const jobId = '507f1f77bcf86cd799439013';
    const dto = {
      effect: 'detect-objects',
      modelId: 'mdl_detect',
      parameters: { confidence: 0.85 },
    };
    const expected = {
      id: '507f1f77bcf86cd799439014',
      status: JobStatus.QUEUED,
      attempt: 2,
    };
    jobsService.retry.mockResolvedValue(expected);

    const result = await controller.retry(jobId, dto, user);

    expect(jobsService.retry).toHaveBeenCalledWith(jobId, dto, user);
    expect(result).toEqual(expected);
  });
});
