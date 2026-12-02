import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Batch, BatchDocument } from '../batches/schemas/batch.schema';
import { Image, ImageDocument } from '../images/schemas/image.schema';
import { Project, ProjectDocument } from '../projects/schemas/project.schema';
import { User, UserDocument } from '../users/schemas/user.schema';

type IndexFields = Record<string, 1>;
type IndexedModel =
  | Model<UserDocument>
  | Model<ProjectDocument>
  | Model<ImageDocument>
  | Model<BatchDocument>;

@Injectable()
export class AdminMetricsIndexesService implements OnModuleInit {
  private readonly logger = new Logger(AdminMetricsIndexesService.name);

  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Project.name)
    private readonly projectModel: Model<ProjectDocument>,
    @InjectModel(Image.name)
    private readonly imageModel: Model<ImageDocument>,
    @InjectModel(Batch.name)
    private readonly batchModel: Model<BatchDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    const indexes: Array<{ model: IndexedModel; fields: IndexFields }> = [
      { model: this.userModel, fields: { deleted: 1, createdAt: 1 } },
      { model: this.projectModel, fields: { deleted: 1, createdAt: 1 } },
      { model: this.imageModel, fields: { deleted: 1, createdAt: 1 } },
      {
        model: this.imageModel,
        fields: { status: 1, deleted: 1, createdAt: 1 },
      },
      { model: this.batchModel, fields: { createdAt: 1 } },
      { model: this.batchModel, fields: { status: 1, createdAt: 1 } },
    ];

    await Promise.all(
      indexes.map(async ({ model, fields }) => {
        try {
          await model.collection.createIndex(fields);
        } catch (error: unknown) {
          this.logger.warn(
            {
              error: error instanceof Error ? error.message : String(error),
              fields,
            },
            'Falha ao criar índice de métricas administrativas',
          );
        }
      }),
    );
  }
}
