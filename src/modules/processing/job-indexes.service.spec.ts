import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { JobIndexesService } from './job-indexes.service';
import { Job } from './schemas/job.schema';

describe('JobIndexesService', () => {
  it('cria índice único parcial para jobs ativos por imagem', async () => {
    const createIndexes = jest.fn().mockResolvedValue([]);
    const module = await Test.createTestingModule({
      providers: [
        JobIndexesService,
        {
          provide: getModelToken(Job.name),
          useValue: { collection: { createIndexes } },
        },
      ],
    }).compile();

    await module.get(JobIndexesService).onModuleInit();

    expect(createIndexes).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ key: { jobId: 1 }, unique: true }),
        expect.objectContaining({
          key: { imageId: 1 },
          unique: true,
          partialFilterExpression: { status: { $in: ['queued', 'running'] } },
        }),
        expect.objectContaining({
          key: { retryOf: 1 },
          unique: true,
          sparse: true,
        }),
        expect.objectContaining({ key: { ownerId: 1, createdAt: -1 } }),
        expect.objectContaining({
          key: { ownerId: 1, status: 1, createdAt: -1 },
        }),
        expect.objectContaining({
          key: { ownerId: 1, imageId: 1, createdAt: -1 },
        }),
        expect.objectContaining({ key: { status: 1, createdAt: 1, _id: 1 } }),
        expect.objectContaining({ key: { rootJobId: 1 } }),
      ]),
    );
  });
});
