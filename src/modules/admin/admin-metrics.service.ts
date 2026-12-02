import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BatchStatus } from '../batches/enums/batch.status.enum';
import { Batch, BatchDocument } from '../batches/schemas/batch.schema';
import { withTimeout } from '../health/with-timeout';
import { ImageStatus } from '../images/enums/image.status.enum';
import { Image, ImageDocument } from '../images/schemas/image.schema';
import { Project, ProjectDocument } from '../projects/schemas/project.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { AdminMetricsResponseDto } from './dto/admin-metrics-response.dto';
import { AdminMetricsPeriod } from './dto/query-admin-metrics.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const AGGREGATE_TIMEOUT_MS = 1000;
const CURRENT = 'current';
const PREVIOUS = 'previous';

interface CountRow {
  _id: string;
  count: number;
}

interface FailureRow extends CountRow {
  failed: number;
}

interface StorageRow {
  _id: string;
  bytes: number;
}

interface TotalRow {
  _id: string | null;
  total: number;
}

interface UserTotalRow extends TotalRow {
  active: number;
}

interface ImageTotalRow extends TotalRow {
  bytes: number;
}

interface TodayJobsRow {
  _id: string | null;
  count: number;
  failed: number;
  durationMs: number | null;
}

interface PeriodRange {
  from: Date;
  to: Date;
  previousFrom: Date;
  previousTo: Date;
}

@Injectable()
export class AdminMetricsService {
  private readonly logger = new Logger(AdminMetricsService.name);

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

  async getMetrics(
    days: AdminMetricsPeriod = 30,
  ): Promise<AdminMetricsResponseDto> {
    const range = this.buildRange(days, new Date());
    const todayFrom = new Date(range.to.getTime() - DAY_MS);
    const bucket = {
      $cond: [{ $lt: ['$createdAt', range.from] }, PREVIOUS, CURRENT],
    };
    const countGroup = { _id: bucket, count: { $sum: 1 } };
    const activeMatch = {
      createdAt: { $gte: range.previousFrom, $lt: range.to },
      deleted: { $ne: true },
    };
    const allMatch = {
      createdAt: { $gte: range.previousFrom, $lt: range.to },
    };
    const totalsMatch = {
      createdAt: { $lt: range.to },
      deleted: { $ne: true },
    };

    const [
      users,
      projects,
      images,
      storage,
      jobs,
      userTotals,
      projectTotals,
      imageTotals,
      todayJobs,
    ] = await Promise.all([
      this.query<CountRow>(
        this.userModel
          .aggregate([{ $match: activeMatch }, { $group: countGroup }])
          .option({ maxTimeMS: AGGREGATE_TIMEOUT_MS }),
        'users',
      ),
      this.query<CountRow>(
        this.projectModel
          .aggregate([{ $match: activeMatch }, { $group: countGroup }])
          .option({ maxTimeMS: AGGREGATE_TIMEOUT_MS }),
        'projects',
      ),
      this.query<FailureRow>(
        this.imageModel
          .aggregate([
            { $match: activeMatch },
            {
              $group: {
                ...countGroup,
                failed: {
                  $sum: {
                    $cond: [{ $eq: ['$status', ImageStatus.FAILED] }, 1, 0],
                  },
                },
              },
            },
          ])
          .option({ maxTimeMS: AGGREGATE_TIMEOUT_MS }),
        'images',
      ),
      this.query<StorageRow>(
        this.imageModel
          .aggregate([
            { $match: activeMatch },
            {
              $group: {
                _id: bucket,
                bytes: { $sum: { $ifNull: ['$sizeBytes', 0] } },
              },
            },
          ])
          .option({ maxTimeMS: AGGREGATE_TIMEOUT_MS }),
        'storageBytes',
      ),
      this.query<FailureRow>(
        this.batchModel
          .aggregate([
            { $match: allMatch },
            {
              $group: {
                ...countGroup,
                failed: {
                  $sum: {
                    $cond: [{ $eq: ['$status', BatchStatus.FAILED] }, 1, 0],
                  },
                },
              },
            },
          ])
          .option({ maxTimeMS: AGGREGATE_TIMEOUT_MS }),
        'jobs',
      ),
      this.query<UserTotalRow>(
        this.userModel
          .aggregate([
            { $match: totalsMatch },
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                active: {
                  $sum: {
                    $cond: [{ $eq: ['$status', 'ACTIVE'] }, 1, 0],
                  },
                },
              },
            },
          ])
          .option({ maxTimeMS: AGGREGATE_TIMEOUT_MS }),
        'userTotals',
      ),
      this.query<TotalRow>(
        this.projectModel
          .aggregate([
            { $match: totalsMatch },
            { $group: { _id: null, total: { $sum: 1 } } },
          ])
          .option({ maxTimeMS: AGGREGATE_TIMEOUT_MS }),
        'projectTotals',
      ),
      this.query<ImageTotalRow>(
        this.imageModel
          .aggregate([
            { $match: totalsMatch },
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                bytes: { $sum: { $ifNull: ['$sizeBytes', 0] } },
              },
            },
          ])
          .option({ maxTimeMS: AGGREGATE_TIMEOUT_MS }),
        'imageTotals',
      ),
      this.query<TodayJobsRow>(
        this.batchModel
          .aggregate([
            { $match: { createdAt: { $gte: todayFrom, $lt: range.to } } },
            {
              $group: {
                _id: null,
                count: { $sum: 1 },
                failed: {
                  $sum: {
                    $cond: [{ $eq: ['$status', BatchStatus.FAILED] }, 1, 0],
                  },
                },
                durationMs: {
                  $avg: {
                    $cond: [
                      {
                        $in: [
                          '$status',
                          [BatchStatus.COMPLETED, BatchStatus.PARTIAL],
                        ],
                      },
                      { $subtract: ['$updatedAt', '$createdAt'] },
                      null,
                    ],
                  },
                },
              },
            },
          ])
          .option({ maxTimeMS: AGGREGATE_TIMEOUT_MS }),
        'todayJobs',
      ),
    ]);

    const imageCounts = this.pair(images, (row) => row.count);
    const imageFailures = this.pair(images, (row) => row.failed);
    const jobCounts = this.pair(jobs, (row) => row.count);
    const jobFailures = this.pair(jobs, (row) => row.failed);
    const today = todayJobs[0];

    return {
      period: {
        days,
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        previousFrom: range.previousFrom.toISOString(),
        previousTo: range.previousTo.toISOString(),
      },
      users: this.pair(users, (row) => row.count),
      projects: this.pair(projects, (row) => row.count),
      images: imageCounts,
      jobs: jobCounts,
      storageBytes: this.pair(storage, (row) => row.bytes),
      errorRate: {
        current: this.rate(imageFailures.current, imageCounts.current),
        previous: this.rate(imageFailures.previous, imageCounts.previous),
      },
      jobFailureRate: {
        current: this.rate(jobFailures.current, jobCounts.current),
        previous: this.rate(jobFailures.previous, jobCounts.previous),
      },
      totalUsers: userTotals[0]?.total ?? 0,
      activeUsers: userTotals[0]?.active ?? 0,
      totalProjects: projectTotals[0]?.total ?? 0,
      totalImages: imageTotals[0]?.total ?? 0,
      totalStorageBytes: imageTotals[0]?.bytes ?? 0,
      jobsToday: today?.count ?? 0,
      failureRate: this.rate(today?.failed ?? 0, today?.count ?? 0),
      averageProcessingTimeSeconds: this.seconds(today?.durationMs),
    };
  }

  private buildRange(days: AdminMetricsPeriod, now: Date): PeriodRange {
    const to = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
    );
    const from = new Date(to.getTime() - days * DAY_MS);
    const previousFrom = new Date(from.getTime() - days * DAY_MS);
    return { from, to, previousFrom, previousTo: from };
  }

  private pair<T extends { _id: string }>(
    rows: T[],
    value: (row: T) => number,
  ): { current: number; previous: number } {
    const current = rows.find((row) => row._id === CURRENT);
    const previous = rows.find((row) => row._id === PREVIOUS);
    return {
      current: current ? value(current) : 0,
      previous: previous ? value(previous) : 0,
    };
  }

  private rate(failed: number, total: number): number {
    return total === 0 ? 0 : Math.round((failed / total) * 10000) / 100;
  }

  private seconds(durationMs: number | null | undefined): number {
    if (durationMs === null || durationMs === undefined) return 0;
    return Math.round((durationMs / 1000) * 100) / 100;
  }

  private async query<T>(work: Promise<T[]>, label: string): Promise<T[]> {
    try {
      return await withTimeout(work, AGGREGATE_TIMEOUT_MS);
    } catch (error: unknown) {
      this.logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        `Falha ao consultar métricas administrativas: ${label}`,
      );
      throw new ServiceUnavailableException('admin_metrics_unavailable');
    }
  }
}
