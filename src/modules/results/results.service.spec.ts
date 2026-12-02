import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import type { AuthUser } from '../auth/strategies/jwt.strategy';
import { ImageStatus } from '../images/enums/image.status.enum';
import { JobStage } from '../processing/enums/job-stage.enum';
import { JobStatus } from '../processing/enums/job-status.enum';
import { Role } from '../users/enums/role.enum';
import { ResultsService } from './results.service';

const IMAGE_ID = new Types.ObjectId('507f1f77bcf86cd799439012');
const USER: AuthUser = {
  id: 'user-1',
  email: 'user@example.com',
  roles: [Role.USER],
  tokenVersion: 0,
};

function image(overrides: Record<string, unknown> = {}) {
  return {
    _id: IMAGE_ID,
    storageKey: 'originals/foto.jpg',
    url: 'https://cdn.example.com/originals/foto.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 2048,
    width: 1200,
    height: 800,
    status: ImageStatus.DONE,
    effect: 'enhance',
    processedKey: 'processed/foto.webp',
    processedUrl: 'https://cdn.example.com/processed/foto.webp',
    updatedAt: new Date('2026-11-26T12:05:00.000Z'),
    ...overrides,
  };
}

function job(overrides: Record<string, unknown> = {}) {
  return {
    jobId: 'job-1',
    effect: 'enhance',
    modelId: 'mdl_1',
    parameters: { brightness: 2 },
    effectiveAiConfig: { modelId: 'mdl_1', parameters: { brightness: 2 } },
    status: JobStatus.COMPLETED,
    stage: JobStage.PREPARATION,
    progress: 100,
    attempt: 1,
    createdAt: new Date('2026-11-26T12:00:00.000Z'),
    updatedAt: new Date('2026-11-26T12:05:00.000Z'),
    ...overrides,
  };
}

function build(imageDoc: unknown, jobDoc: unknown = null) {
  const images = {
    findImageForMutation: jest.fn().mockResolvedValue(imageDoc),
  };
  const jobs = {
    findOne: jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(jobDoc),
    }),
  };
  return {
    service: new ResultsService(images as never, jobs as never),
    images,
    jobs,
  };
}

describe('ResultsService', () => {
  it('returns 200 with artifacts and job metadata for a completed image', async () => {
    const { service, jobs } = build(image(), job());

    const result = await service.getResult(IMAGE_ID.toString(), USER);

    expect(result.statusCode).toBe(200);
    expect(result.body).toMatchObject({
      status: 'completed',
      imageId: IMAGE_ID.toString(),
      jobId: 'job-1',
      modelId: 'mdl_1',
      parameters: { brightness: 2 },
      stageTimings: [],
      processedKey: 'processed/foto.webp',
      processedUrl: 'https://cdn.example.com/processed/foto.webp',
      resultKeys: {
        processedKey: 'processed/foto.webp',
        processedUrl: 'https://cdn.example.com/processed/foto.webp',
        detections: [],
      },
      original: {
        key: 'originals/foto.jpg',
        downloadUrl: `/api/images/${IMAGE_ID.toString()}/artifacts/original`,
      },
      result: {
        key: 'processed/foto.webp',
        downloadUrl: `/api/images/${IMAGE_ID.toString()}/artifacts/processed`,
      },
      startedAt: '2026-11-26T12:00:00.000Z',
      completedAt: '2026-11-26T12:05:00.000Z',
    });
    expect(jobs.findOne).toHaveBeenCalledWith({ imageId: IMAGE_ID });
  });

  it('returns 202 with job status while processing', async () => {
    const { service } = build(
      image({
        status: ImageStatus.PROCESSING,
        processedKey: undefined,
        processedUrl: undefined,
      }),
      job({ status: JobStatus.RUNNING, progress: 40 }),
    );

    const result = await service.getResult(IMAGE_ID.toString(), USER);

    expect(result.statusCode).toBe(202);
    expect(result.body).toMatchObject({
      status: 'running',
      jobStatus: 'running',
      jobId: 'job-1',
      stage: 'preparation',
      progress: 40,
      stageTimings: [],
    });
  });

  it('returns 202 while the image is processing even without a job', async () => {
    const { service } = build(image({ status: ImageStatus.PROCESSING }), null);

    await expect(
      service.getResult(IMAGE_ID.toString(), USER),
    ).resolves.toMatchObject({
      statusCode: 202,
      body: { status: 'processing' },
    });
  });

  it('returns 404 when there is no result and no active job', async () => {
    const { service } = build(image({ status: ImageStatus.UPLOADED }), null);

    await expect(service.getResult(IMAGE_ID.toString(), USER)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('propagates the owner-only 404 from the image lookup', async () => {
    const { service, images } = build(null);
    images.findImageForMutation.mockRejectedValue(
      new NotFoundException('Imagem não encontrada.'),
    );

    await expect(service.getResult(IMAGE_ID.toString(), USER)).rejects.toThrow(
      NotFoundException,
    );
  });
});
