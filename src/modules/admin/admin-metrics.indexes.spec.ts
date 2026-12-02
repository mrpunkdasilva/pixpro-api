import { Logger } from '@nestjs/common';
import { Model } from 'mongoose';
import { BatchDocument } from '../batches/schemas/batch.schema';
import { ImageDocument } from '../images/schemas/image.schema';
import { ProjectDocument } from '../projects/schemas/project.schema';
import { UserDocument } from '../users/schemas/user.schema';
import { AdminMetricsIndexesService } from './admin-metrics.indexes.service';

describe('AdminMetricsIndexesService', () => {
  let service: AdminMetricsIndexesService;
  let userCreateIndex: jest.Mock;
  let projectCreateIndex: jest.Mock;
  let imageCreateIndex: jest.Mock;
  let batchCreateIndex: jest.Mock;
  let warn: jest.SpyInstance;

  const model = (createIndex: jest.Mock) =>
    ({ collection: { createIndex } }) as unknown as Model<never>;

  beforeEach(() => {
    userCreateIndex = jest.fn().mockResolvedValue('deleted_1_createdAt_1');
    projectCreateIndex = jest.fn().mockResolvedValue('deleted_1_createdAt_1');
    imageCreateIndex = jest.fn().mockResolvedValue('deleted_1_createdAt_1');
    batchCreateIndex = jest.fn().mockResolvedValue('createdAt_1');
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    service = new AdminMetricsIndexesService(
      model(userCreateIndex) as unknown as Model<UserDocument>,
      model(projectCreateIndex) as unknown as Model<ProjectDocument>,
      model(imageCreateIndex) as unknown as Model<ImageDocument>,
      model(batchCreateIndex) as unknown as Model<BatchDocument>,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('creates the indexes that support the bounded aggregations', async () => {
    await service.onModuleInit();

    expect(userCreateIndex).toHaveBeenCalledWith({ deleted: 1, createdAt: 1 });
    expect(projectCreateIndex).toHaveBeenCalledWith({
      deleted: 1,
      createdAt: 1,
    });
    expect(imageCreateIndex).toHaveBeenCalledWith({ deleted: 1, createdAt: 1 });
    expect(imageCreateIndex).toHaveBeenCalledWith({
      status: 1,
      deleted: 1,
      createdAt: 1,
    });
    expect(batchCreateIndex).toHaveBeenCalledWith({ createdAt: 1 });
    expect(batchCreateIndex).toHaveBeenCalledWith({ status: 1, createdAt: 1 });
  });

  it('logs an index failure without breaking startup', async () => {
    userCreateIndex.mockRejectedValueOnce(new Error('mongo indisponível'));

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      {
        error: 'mongo indisponível',
        fields: { deleted: 1, createdAt: 1 },
      },
      'Falha ao criar índice de métricas administrativas',
    );
  });
});
