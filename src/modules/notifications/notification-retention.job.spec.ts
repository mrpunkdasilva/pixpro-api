import { NotificationRetentionJob } from './notification-retention.job';

const NOW = new Date('2026-11-26T12:00:00.000Z');

describe('NotificationRetentionJob', () => {
  let model: { find: jest.Mock; deleteMany: jest.Mock };
  let job: NotificationRetentionJob;
  let rows: Array<{ _id: string }>;

  const createJob = (retentionDays: number, jobIntervalMs = 0) =>
    new NotificationRetentionJob(model as never, {
      retentionDays,
      jobIntervalMs,
      jobBatchSize: 2,
    });

  beforeEach(() => {
    rows = [{ _id: 'old-1' }, { _id: 'old-2' }];
    model = {
      find: jest.fn().mockImplementation(() => ({
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockImplementation(async () => rows),
      })),
      deleteMany: jest
        .fn()
        .mockImplementation(async (filter: { _id: { $in: string[] } }) => {
          const ids = filter._id.$in;
          rows = rows.filter((row) => !ids.includes(row._id));
          return { deletedCount: ids.length };
        }),
    };
    job = createJob(30);
  });

  it('deletes notifications older than 30 days in batches', async () => {
    const summary = await job.runOnce(NOW);

    const cutoff = model.find.mock.calls[0][0].createdAt.$lt as Date;
    expect(cutoff.toISOString()).toBe('2026-10-27T12:00:00.000Z');
    expect(model.find.mock.calls[0][1]).toEqual({ _id: 1 });
    expect(model.deleteMany).toHaveBeenCalledWith({
      _id: { $in: ['old-1', 'old-2'] },
      createdAt: { $lt: cutoff },
    });
    expect(summary).toEqual({ deleted: 2 });
  });

  it('is repeatable and stops when nothing is left', async () => {
    await job.runOnce(NOW);
    rows = [];
    model.find.mockReturnValue({
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    });

    await expect(job.runOnce(NOW)).resolves.toEqual({ deleted: 0 });
    expect(model.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('does not schedule a timer when the interval is zero', () => {
    const spy = jest.spyOn(global, 'setInterval');
    job.onApplicationBootstrap();
    job.onModuleDestroy();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
