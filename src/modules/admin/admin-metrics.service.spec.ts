import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Model } from 'mongoose';
import { BatchDocument } from '../batches/schemas/batch.schema';
import { ImageDocument } from '../images/schemas/image.schema';
import { ProjectDocument } from '../projects/schemas/project.schema';
import { UserDocument } from '../users/schemas/user.schema';
import { AdminMetricsService } from './admin-metrics.service';

const NOW = new Date('2026-11-26T13:45:12.345Z');
const TO = new Date('2026-11-27T00:00:00.000Z');
const FROM_7 = new Date('2026-11-20T00:00:00.000Z');
const PREVIOUS_FROM_7 = new Date('2026-11-13T00:00:00.000Z');
const FROM_30 = new Date('2026-10-28T00:00:00.000Z');
const PREVIOUS_FROM_30 = new Date('2026-09-28T00:00:00.000Z');
const FROM_90 = new Date('2026-08-29T00:00:00.000Z');
const PREVIOUS_FROM_90 = new Date('2026-05-31T00:00:00.000Z');

const counts = (current: number, previous: number) => [
  { _id: 'current', count: current },
  { _id: 'previous', count: previous },
];

const failures = (
  current: number,
  currentFailed: number,
  previous: number,
  previousFailed: number,
) => [
  { _id: 'current', count: current, failed: currentFailed },
  { _id: 'previous', count: previous, failed: previousFailed },
];

const storage = (current: number, previous: number) => [
  { _id: 'current', bytes: current },
  { _id: 'previous', bytes: previous },
];

const USER_TOTALS = [{ _id: null, total: 12, active: 9 }];
const PROJECT_TOTALS = [{ _id: null, total: 7 }];
const IMAGE_TOTALS = [{ _id: null, total: 8, bytes: 8192 }];
const TODAY_JOBS = [{ _id: null, count: 4, failed: 1, durationMs: 12500 }];

const aggregate = (result: unknown[] | Promise<unknown[]>) => ({
  option: jest.fn().mockReturnValue(result),
});

describe('AdminMetricsService', () => {
  let service: AdminMetricsService;
  let userModel: { aggregate: jest.Mock };
  let projectModel: { aggregate: jest.Mock };
  let imageModel: { aggregate: jest.Mock };
  let batchModel: { aggregate: jest.Mock };
  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    userModel = { aggregate: jest.fn() };
    userModel.aggregate
      .mockReturnValueOnce(aggregate(counts(10, 4)))
      .mockReturnValueOnce(aggregate(USER_TOTALS));
    projectModel = { aggregate: jest.fn() };
    projectModel.aggregate
      .mockReturnValueOnce(aggregate(counts(5, 2)))
      .mockReturnValueOnce(aggregate(PROJECT_TOTALS));
    imageModel = { aggregate: jest.fn() };
    imageModel.aggregate
      .mockReturnValueOnce(aggregate(failures(3, 1, 5, 2)))
      .mockReturnValueOnce(aggregate(storage(4096, 1024)))
      .mockReturnValueOnce(aggregate(IMAGE_TOTALS));
    batchModel = { aggregate: jest.fn() };
    batchModel.aggregate
      .mockReturnValueOnce(aggregate(failures(6, 1, 4, 2)))
      .mockReturnValueOnce(aggregate(TODAY_JOBS));

    service = new AdminMetricsService(
      userModel as unknown as Model<UserDocument>,
      projectModel as unknown as Model<ProjectDocument>,
      imageModel as unknown as Model<ImageDocument>,
      batchModel as unknown as Model<BatchDocument>,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('returns the full shape with a 30-day default and UTC half-open bounds', async () => {
    const result = await service.getMetrics();

    expect(Object.keys(result)).toEqual([
      'period',
      'users',
      'projects',
      'images',
      'jobs',
      'storageBytes',
      'errorRate',
      'jobFailureRate',
      'totalUsers',
      'activeUsers',
      'totalProjects',
      'totalImages',
      'totalStorageBytes',
      'jobsToday',
      'failureRate',
      'averageProcessingTimeSeconds',
    ]);
    expect(result.period).toEqual({
      days: 30,
      from: FROM_30.toISOString(),
      to: TO.toISOString(),
      previousFrom: PREVIOUS_FROM_30.toISOString(),
      previousTo: FROM_30.toISOString(),
    });
    for (const value of [
      ...Object.values(result.users),
      ...Object.values(result.projects),
      ...Object.values(result.images),
      ...Object.values(result.jobs),
      ...Object.values(result.storageBytes),
      ...Object.values(result.errorRate),
      ...Object.values(result.jobFailureRate),
      result.totalUsers,
      result.activeUsers,
      result.totalProjects,
      result.totalImages,
      result.totalStorageBytes,
      result.jobsToday,
      result.failureRate,
      result.averageProcessingTimeSeconds,
    ]) {
      expect(typeof value).toBe('number');
    }
  });

  it.each([
    [7, FROM_7, PREVIOUS_FROM_7],
    [90, FROM_90, PREVIOUS_FROM_90],
  ] as const)(
    'uses UTC day boundaries for a %i-day period',
    async (days, from, previousFrom) => {
      const result = await service.getMetrics(days);

      expect(result.period).toEqual({
        days,
        from: from.toISOString(),
        to: TO.toISOString(),
        previousFrom: previousFrom.toISOString(),
        previousTo: from.toISOString(),
      });
    },
  );

  it('builds exact bounded pipelines for current and previous periods', async () => {
    await service.getMetrics(7);

    const activeMatch = {
      createdAt: { $gte: PREVIOUS_FROM_7, $lt: TO },
      deleted: { $ne: true },
    };
    const allMatch = { createdAt: { $gte: PREVIOUS_FROM_7, $lt: TO } };
    const bucket = {
      $cond: [{ $lt: ['$createdAt', FROM_7] }, 'previous', 'current'],
    };
    const countGroup = { _id: bucket, count: { $sum: 1 } };

    expect(userModel.aggregate).toHaveBeenCalledTimes(2);
    expect(userModel.aggregate).toHaveBeenCalledWith([
      { $match: activeMatch },
      { $group: countGroup },
    ]);
    expect(projectModel.aggregate).toHaveBeenCalledWith([
      { $match: activeMatch },
      { $group: countGroup },
    ]);
    expect(imageModel.aggregate).toHaveBeenNthCalledWith(1, [
      { $match: activeMatch },
      {
        $group: {
          ...countGroup,
          failed: {
            $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] },
          },
        },
      },
    ]);
    expect(imageModel.aggregate).toHaveBeenNthCalledWith(2, [
      { $match: activeMatch },
      {
        $group: {
          _id: bucket,
          bytes: { $sum: { $ifNull: ['$sizeBytes', 0] } },
        },
      },
    ]);
    expect(batchModel.aggregate).toHaveBeenCalledWith([
      { $match: allMatch },
      {
        $group: {
          ...countGroup,
          failed: {
            $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] },
          },
        },
      },
    ]);
    for (const model of [userModel, projectModel, imageModel, batchModel]) {
      for (const result of model.aggregate.mock.results) {
        expect(result.value.option).toHaveBeenCalledWith({ maxTimeMS: 1000 });
      }
    }
  });

  it('uses bounded totals and UTC-day job pipelines', async () => {
    await service.getMetrics(7);

    const totalsMatch = {
      createdAt: { $lt: TO },
      deleted: { $ne: true },
    };
    expect(userModel.aggregate).toHaveBeenNthCalledWith(2, [
      { $match: totalsMatch },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          active: { $sum: { $cond: [{ $eq: ['$status', 'ACTIVE'] }, 1, 0] } },
        },
      },
    ]);
    expect(projectModel.aggregate).toHaveBeenNthCalledWith(2, [
      { $match: totalsMatch },
      { $group: { _id: null, total: { $sum: 1 } } },
    ]);
    expect(imageModel.aggregate).toHaveBeenNthCalledWith(3, [
      { $match: totalsMatch },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          bytes: { $sum: { $ifNull: ['$sizeBytes', 0] } },
        },
      },
    ]);
    expect(batchModel.aggregate).toHaveBeenNthCalledWith(2, [
      {
        $match: {
          createdAt: {
            $gte: new Date('2026-11-26T00:00:00.000Z'),
            $lt: TO,
          },
        },
      },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          failed: { $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] } },
          durationMs: {
            $avg: {
              $cond: [
                { $in: ['$status', ['COMPLETED', 'PARTIAL']] },
                { $subtract: ['$updatedAt', '$createdAt'] },
                null,
              ],
            },
          },
        },
      },
    ]);
  });

  it('splits current and previous counts and sums storage per period', async () => {
    const result = await service.getMetrics(7);

    expect(result.users).toEqual({ current: 10, previous: 4 });
    expect(result.projects).toEqual({ current: 5, previous: 2 });
    expect(result.images).toEqual({ current: 3, previous: 5 });
    expect(result.jobs).toEqual({ current: 6, previous: 4 });
    expect(result.storageBytes).toEqual({ current: 4096, previous: 1024 });
  });

  it('returns flat totals, today jobs, failure rate and processing time', async () => {
    const result = await service.getMetrics(7);

    expect(result.totalUsers).toBe(12);
    expect(result.activeUsers).toBe(9);
    expect(result.totalProjects).toBe(7);
    expect(result.totalImages).toBe(8);
    expect(result.totalStorageBytes).toBe(8192);
    expect(result.jobsToday).toBe(4);
    expect(result.failureRate).toBe(25);
    expect(result.averageProcessingTimeSeconds).toBe(12.5);
  });

  it('rounds rates to two decimals', async () => {
    const result = await service.getMetrics(7);

    expect(result.errorRate).toEqual({ current: 33.33, previous: 40 });
    expect(result.jobFailureRate).toEqual({ current: 16.67, previous: 50 });
  });

  it('returns zero rates and counts when the periods are empty', async () => {
    for (const model of [userModel, projectModel, imageModel, batchModel]) {
      model.aggregate.mockReset().mockReturnValue(aggregate([]));
    }

    const result = await service.getMetrics(7);

    expect(result.users).toEqual({ current: 0, previous: 0 });
    expect(result.projects).toEqual({ current: 0, previous: 0 });
    expect(result.images).toEqual({ current: 0, previous: 0 });
    expect(result.jobs).toEqual({ current: 0, previous: 0 });
    expect(result.storageBytes).toEqual({ current: 0, previous: 0 });
    expect(result.errorRate).toEqual({ current: 0, previous: 0 });
    expect(result.jobFailureRate).toEqual({ current: 0, previous: 0 });
    expect(result.totalUsers).toBe(0);
    expect(result.activeUsers).toBe(0);
    expect(result.totalProjects).toBe(0);
    expect(result.totalImages).toBe(0);
    expect(result.totalStorageBytes).toBe(0);
    expect(result.jobsToday).toBe(0);
    expect(result.failureRate).toBe(0);
    expect(result.averageProcessingTimeSeconds).toBe(0);
  });

  it('reports unavailable and logs when an aggregate times out', async () => {
    userModel.aggregate
      .mockReset()
      .mockReturnValueOnce(aggregate(new Promise(() => undefined)))
      .mockReturnValue(aggregate(counts(10, 4)));

    const result = expect(service.getMetrics(7)).rejects.toThrow(
      ServiceUnavailableException,
    );
    await jest.advanceTimersByTimeAsync(1001);

    await result;
    expect(warn).toHaveBeenCalledWith(
      { error: 'timed out after 1000ms' },
      'Falha ao consultar métricas administrativas: users',
    );
  });

  it('reports unavailable when one aggregate rejects', async () => {
    batchModel.aggregate
      .mockReset()
      .mockReturnValueOnce(
        aggregate(Promise.reject(new Error('mongo indisponível'))),
      )
      .mockReturnValue(aggregate(failures(6, 1, 4, 2)));

    await expect(service.getMetrics(7)).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(warn).toHaveBeenCalledWith(
      { error: 'mongo indisponível' },
      'Falha ao consultar métricas administrativas: jobs',
    );
  });
});
