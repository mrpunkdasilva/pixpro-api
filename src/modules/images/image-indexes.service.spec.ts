import { GALLERY_INDEXES, ImageDocument } from './schemas/image.schema';
import { ImageIndexesService } from './image-indexes.service';
import type { Model } from 'mongoose';

describe('ImageIndexesService', () => {
  it('creates every gallery index explicitly on startup', async () => {
    const createIndexes = jest.fn().mockResolvedValue(undefined);
    const model = {
      collection: { createIndexes },
    } as unknown as Model<ImageDocument>;
    const service = new ImageIndexesService(model);

    await service.onModuleInit();

    expect(createIndexes).toHaveBeenCalledWith(
      Object.values(GALLERY_INDEXES).map((fields) => ({ key: { ...fields } })),
    );
  });

  it('keeps startup alive when index creation fails', async () => {
    const createIndexes = jest.fn().mockRejectedValue(new Error('offline'));
    const model = {
      collection: { createIndexes },
    } as unknown as Model<ImageDocument>;
    const service = new ImageIndexesService(model);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
  });
});
