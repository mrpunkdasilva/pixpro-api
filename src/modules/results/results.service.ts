import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { ImagesService } from '../images/images.service';
import type { ImageDocument } from '../images/schemas/image.schema';
import { ImageStatus } from '../images/enums/image.status.enum';
import {
  ACTIVE_JOB_STATUSES,
  Job,
  JobDocument,
} from '../processing/schemas/job.schema';
import {
  CompletedResultDto,
  ProcessingResultDto,
  ResultArtifactDto,
  ResultKeysDto,
} from './dto/result-response.dto';

export type ResultResponse = CompletedResultDto | ProcessingResultDto;

export interface ResultEnvelope {
  statusCode: HttpStatus.OK | HttpStatus.ACCEPTED;
  body: ResultResponse;
}

@Injectable()
export class ResultsService {
  constructor(
    private readonly images: ImagesService,
    @InjectModel(Job.name) private readonly jobs: Model<JobDocument>,
  ) {}

  async getResult(id: string, user: AuthUser): Promise<ResultEnvelope> {
    // findImageForMutation devolve 404 para imagem inexistente ou de outro
    // usuário, sem revelar a existência do recurso.
    const image = await this.images.findImageForMutation(id, user);
    const job = await this.jobs
      .findOne({ imageId: image._id })
      .sort({ createdAt: -1, _id: -1 })
      .exec();

    const processedKey = image.resultKey ?? image.processedKey ?? null;
    if (image.status === ImageStatus.DONE && processedKey) {
      return { statusCode: HttpStatus.OK, body: this.completed(image, job) };
    }

    const active = job && ACTIVE_JOB_STATUSES.includes(job.status);
    if (active || image.status === ImageStatus.PROCESSING) {
      return {
        statusCode: HttpStatus.ACCEPTED,
        body: this.processing(image, job),
      };
    }

    throw new NotFoundException('Resultado não encontrado.');
  }

  private baseArtifact(
    id: string,
    kind: 'original' | 'processed',
    key: string | null,
    url: string | null,
    mimeType: string | null,
    width: number | null,
    height: number | null,
    sizeBytes: number | null,
  ): ResultArtifactDto {
    return {
      key: key ?? '',
      url,
      downloadUrl: `/api/images/${id}/artifacts/${kind}`,
      mimeType,
      width,
      height,
      sizeBytes,
    };
  }

  private completed(
    image: ImageDocument,
    job: JobDocument | null,
  ): CompletedResultDto {
    const id = String(image._id);
    const processedKey = image.resultKey ?? image.processedKey ?? null;
    const processedUrl = image.resultUrl ?? image.processedUrl ?? null;
    const detections = image.detections ?? [];
    const resultKeys: ResultKeysDto = {
      processedKey,
      processedUrl,
      detections,
    };
    const startedAt = job?.createdAt?.toISOString() ?? null;
    const completedAt =
      (job?.updatedAt ?? image.updatedAt)?.toISOString() ?? null;

    return {
      status: 'completed',
      imageId: id,
      jobId: job?.jobId ?? null,
      effect: job?.effect ?? image.effect ?? null,
      modelId: job?.modelId ?? null,
      parameters: job?.parameters ?? {},
      effectiveAiConfig:
        (job?.effectiveAiConfig as
          Record<string, unknown> | null | undefined) ?? null,
      attempt: job?.attempt ?? null,
      progress: 100,
      stage: job?.stage ?? null,
      stageTimings: [],
      original: this.baseArtifact(
        id,
        'original',
        image.storageKey,
        image.url,
        image.mimeType,
        image.width ?? null,
        image.height ?? null,
        image.sizeBytes ?? null,
      ),
      result: this.baseArtifact(
        id,
        'processed',
        processedKey,
        processedUrl,
        'image/webp',
        null,
        null,
        null,
      ),
      resultKeys,
      processedKey,
      processedUrl,
      detections,
      width: image.width ?? null,
      height: image.height ?? null,
      startedAt,
      completedAt,
    };
  }

  private processing(
    image: ImageDocument,
    job: JobDocument | null,
  ): ProcessingResultDto {
    const id = String(image._id);
    return {
      status: job?.status ?? 'processing',
      imageId: id,
      jobId: job?.jobId ?? null,
      jobStatus: job?.status ?? null,
      stage: job?.stage ?? null,
      progress: job?.progress ?? 0,
      effect: job?.effect ?? image.effect ?? null,
      modelId: job?.modelId ?? null,
      parameters: job?.parameters ?? {},
      effectiveAiConfig:
        (job?.effectiveAiConfig as
          Record<string, unknown> | null | undefined) ?? null,
      attempt: job?.attempt ?? null,
      stageTimings: [],
      original: this.baseArtifact(
        id,
        'original',
        image.storageKey,
        image.url,
        image.mimeType,
        image.width ?? null,
        image.height ?? null,
        image.sizeBytes ?? null,
      ),
      startedAt: job?.createdAt?.toISOString() ?? null,
      completedAt: null,
    };
  }
}
