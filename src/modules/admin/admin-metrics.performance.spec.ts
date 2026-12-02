import { Model, Schema } from 'mongoose';
import { BatchDocument, BatchSchema } from '../batches/schemas/batch.schema';
import { ImageDocument, ImageSchema } from '../images/schemas/image.schema';
import {
  ProjectDocument,
  ProjectSchema,
} from '../projects/schemas/project.schema';
import { UserDocument, UserSchema } from '../users/schemas/user.schema';
import { AdminMetricsService } from './admin-metrics.service';

interface Pipeline {
  $match?: { createdAt?: { $gte: Date; $lt: Date }; [key: string]: unknown };
  $group?: Record<string, unknown>;
  [key: string]: unknown;
}

const aggregate = (result: unknown[]) => ({
  option: jest.fn().mockReturnValue(result),
});

const hasIndex = (schema: Schema, fields: Record<string, 1 | -1>): boolean =>
  schema
    .indexes()
    .some(([keys]) => JSON.stringify(keys) === JSON.stringify(fields));

describe('admin metrics query contract', () => {
  let userModel: { aggregate: jest.Mock };
  let projectModel: { aggregate: jest.Mock };
  let imageModel: { aggregate: jest.Mock };
  let batchModel: { aggregate: jest.Mock };
  let service: AdminMetricsService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-26T13:45:12.345Z'));
    userModel = { aggregate: jest.fn().mockReturnValue(aggregate([])) };
    projectModel = { aggregate: jest.fn().mockReturnValue(aggregate([])) };
    imageModel = { aggregate: jest.fn().mockReturnValue(aggregate([])) };
    batchModel = { aggregate: jest.fn().mockReturnValue(aggregate([])) };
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

  it('executes nine bounded aggregates with a fast mocked model', async () => {
    const result = await service.getMetrics(7);

    expect(userModel.aggregate).toHaveBeenCalledTimes(2);
    expect(projectModel.aggregate).toHaveBeenCalledTimes(2);
    expect(imageModel.aggregate).toHaveBeenCalledTimes(3);
    expect(batchModel.aggregate).toHaveBeenCalledTimes(2);
    expect(result.storageBytes).toEqual({ current: 0, previous: 0 });

    const pipelines = [
      ...userModel.aggregate.mock.calls,
      ...projectModel.aggregate.mock.calls,
      ...imageModel.aggregate.mock.calls,
      ...batchModel.aggregate.mock.calls,
    ].map(([pipeline]: [Pipeline[]]) => pipeline);
    expect(pipelines).toHaveLength(9);

    for (const model of [userModel, projectModel, imageModel, batchModel]) {
      for (const result of model.aggregate.mock.results) {
        expect(result.value.option).toHaveBeenCalledWith({ maxTimeMS: 1000 });
      }
    }

    for (const index of [0, 2, 4, 5, 7]) {
      expect(pipelines[index][0].$match?.createdAt).toEqual({
        $gte: new Date('2026-11-13T00:00:00.000Z'),
        $lt: new Date('2026-11-27T00:00:00.000Z'),
      });
    }
    for (const index of [1, 3, 6]) {
      expect(pipelines[index][0].$match).toEqual({
        createdAt: { $lt: new Date('2026-11-27T00:00:00.000Z') },
        deleted: { $ne: true },
      });
    }
    expect(pipelines[8][0].$match?.createdAt).toEqual({
      $gte: new Date('2026-11-26T00:00:00.000Z'),
      $lt: new Date('2026-11-27T00:00:00.000Z'),
    });

    for (const pipeline of pipelines) {
      expect(pipeline[1]).toHaveProperty('$group');

      const serialized = JSON.stringify(pipeline);
      expect(serialized).not.toContain('$lookup');
      expect(serialized).not.toContain('$project');
      expect(serialized).not.toContain('$unwind');
      for (const field of [
        'email',
        'passwordHash',
        'ownerId',
        'originalName',
        'storageKey',
        'url',
      ]) {
        expect(serialized).not.toContain(field);
      }
    }
  });

  it.each([
    [UserSchema, { deleted: 1, createdAt: 1 }],
    [ProjectSchema, { deleted: 1, createdAt: 1 }],
    [ImageSchema, { deleted: 1, createdAt: 1 }],
    [ImageSchema, { status: 1, deleted: 1, createdAt: 1 }],
    [BatchSchema, { createdAt: 1 }],
    [BatchSchema, { status: 1, createdAt: 1 }],
  ] as Array<[Schema, Record<string, 1 | -1>]>)(
    'declares the supporting index %j',
    (schema, fields) => {
      expect(hasIndex(schema, fields)).toBe(true);
    },
  );
});
