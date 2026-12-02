import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Job, JobDocument, JOB_INDEXES } from './schemas/job.schema';

@Injectable()
export class JobIndexesService implements OnModuleInit {
  private readonly logger = new Logger(JobIndexesService.name);

  constructor(
    @InjectModel(Job.name) private readonly jobModel: Model<JobDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.jobModel.collection.createIndexes(
        Object.values(JOB_INDEXES).map((index) => ({
          key: { ...index.key },
          ...index.options,
        })),
      );
    } catch (error: unknown) {
      this.logger.warn(
        {
          error: error instanceof Error ? error.message : String(error),
        },
        'Falha ao criar índices de jobs de processamento',
      );
    }
  }
}
