import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { GALLERY_INDEXES, Image, ImageDocument } from './schemas/image.schema';

@Injectable()
export class ImageIndexesService implements OnModuleInit {
  private readonly logger = new Logger(ImageIndexesService.name);

  constructor(
    @InjectModel(Image.name)
    private readonly imageModel: Model<ImageDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.imageModel.collection.createIndexes(
        Object.values(GALLERY_INDEXES).map((fields) => ({
          key: { ...fields },
        })),
      );
    } catch (error: unknown) {
      this.logger.warn(
        {
          error: error instanceof Error ? error.message : String(error),
        },
        'Falha ao criar índices da galeria de imagens',
      );
    }
  }
}
