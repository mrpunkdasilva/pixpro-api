import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { Mongoose, Types } from 'mongoose';
import request from 'supertest';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { Project } from '../projects/schemas/project.schema';
import { STORAGE_PROVIDER } from '../storage/storage.tokens';
import { Role } from '../users/enums/role.enum';
import { UsersService } from '../users/users.service';
import { ImageAiStatus } from './enums/image-ai-status.enum';
import { ImageStatus } from './enums/image.status.enum';
import { ImagesController } from './images.controller';
import { ImagesService } from './images.service';
import { Image, ImageSchema } from './schemas/image.schema';
import { Batch } from '../batches/schemas/batch.schema';
import { EventPublisher } from '../events/event-publisher';
import { AiModelCatalogueService } from '../processing/ai/ai-model-catalogue.service';
import { JobsService } from '../processing/jobs.service';
import { ProjectAiConfigService } from '../projects/ai-config/project-ai-config.service';

describe('GET /api/images/:id (integração HTTP)', () => {
  const secret = process.env.JWT_SECRET!;
  const jwt = new JwtService({ secret });
  const ownerId = new Types.ObjectId();
  const imageId = new Types.ObjectId();
  const imageModel = new Mongoose().model(Image.name, ImageSchema);
  const timestamps = {
    createdAt: new Date('2026-11-01T10:00:00.000Z'),
    updatedAt: new Date('2026-11-01T10:01:00.000Z'),
  };
  const metadata = {
    _id: imageId,
    ownerId,
    originalName: 'foto.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 204800,
    width: 2400,
    height: 1600,
    storageKey: 'originals/foto.jpg',
    url: 'https://cdn.example.com/originals/foto.jpg',
    ...timestamps,
  };
  const findOne = jest.fn();
  const download = jest.fn();
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ImagesController],
      providers: [
        ImagesService,
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: new ConfigService({ JWT_SECRET: secret }),
        },
        { provide: UsersService, useValue: { getTokenVersion: async () => 0 } },
        { provide: getModelToken(Image.name), useValue: { findOne } },
        { provide: getModelToken(Project.name), useValue: {} },
        { provide: STORAGE_PROVIDER, useValue: { download } },
        { provide: getModelToken(Batch.name), useValue: {} },
        { provide: EventPublisher, useValue: {} },
        { provide: AiModelCatalogueService, useValue: {} },
        { provide: JobsService, useValue: { start: jest.fn() } },
        {
          provide: ProjectAiConfigService,
          useValue: { resolveForProject: jest.fn() },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  beforeEach(() => {
    findOne.mockReset();
    download.mockReset();
    findOne.mockResolvedValue(imageModel.hydrate(metadata));
  });

  afterAll(async () => {
    await app?.close();
  });

  const get = (id = imageId.toHexString()) =>
    request(app.getHttpServer()).get(`/api/images/${id}`);
  const getArtifact = (kind: string) =>
    request(app.getHttpServer()).get(
      `/api/images/${imageId.toHexString()}/artifacts/${kind}`,
    );
  const token = (id = ownerId, role = Role.USER) =>
    jwt.sign({
      sub: id.toHexString(),
      roles: [role],
      email: 'user@example.com',
      tokenVersion: 0,
    });

  it.each([
    ['original', 'originals/foto.jpg', 'image/jpeg'],
    ['processed', 'processed/foto.webp', 'image/webp'],
  ])('entrega o arquivo %s ao dono', async (kind, key, contentType) => {
    findOne.mockResolvedValue(
      imageModel.hydrate({ ...metadata, processedKey: 'processed/foto.webp' }),
    );
    const bytes = Buffer.from([1, 2, 3]);
    download.mockResolvedValue(bytes);
    await getArtifact(kind)
      .auth(token(), { type: 'bearer' })
      .expect(200)
      .expect('Content-Type', contentType)
      .expect('Cache-Control', 'private, no-store')
      .expect(({ body }) => expect(body).toEqual(bytes));
    expect(download).toHaveBeenCalledWith(key);
  });

  it('bloqueia arquivos privados e retorna 404 quando não há resultado', async () => {
    await getArtifact('original').expect(401);
    await getArtifact('original')
      .auth(token(new Types.ObjectId()), { type: 'bearer' })
      .expect(403);
    await getArtifact('processed')
      .auth(token(), { type: 'bearer' })
      .expect(404);
    expect(download).not.toHaveBeenCalled();
  });

  it('retorna os metadados para o dono e omite derivados indisponíveis', async () => {
    await get()
      .auth(token(), { type: 'bearer' })
      .expect(200)
      .expect(({ body }) => {
        expect(body).toEqual({
          ...metadata,
          _id: imageId.toHexString(),
          ownerId: ownerId.toHexString(),
          createdAt: timestamps.createdAt.toISOString(),
          updatedAt: timestamps.updatedAt.toISOString(),
          batchId: null,
          folderId: null,
          projectId: null,
          position: 0,
          searchName: '',
          storageConfirmedAt: null,
          storagePurgedAt: null,
          deletionRequestedAt: null,
          deleted: false,
          originalKey: metadata.storageKey,
          status: ImageStatus.UPLOADED,
          processingStatus: ImageStatus.UPLOADED,
          aiStatus: ImageAiStatus.NOT_REQUESTED,
          retryable: true,
        });
      });
    expect(findOne).toHaveBeenCalledWith({
      _id: imageId.toHexString(),
      deleted: false,
    });
  });

  it('retorna chaves derivadas e estados para um administrador', async () => {
    const derived = {
      previewKey: 'previews/foto.webp',
      previewUrl: 'https://cdn.example.com/previews/foto.webp',
      processedKey: 'processed/foto.webp',
      processedUrl: 'https://cdn.example.com/processed/foto.webp',
      status: ImageStatus.DONE,
      aiStages: { objectDetection: ImageStatus.DONE },
      detections: [{ label: 'Carro', confidence: 0.95 }],
    };
    findOne.mockResolvedValue(imageModel.hydrate({ ...metadata, ...derived }));
    const response = await get()
      .auth(token(new Types.ObjectId(), Role.ADMIN), { type: 'bearer' })
      .expect(200);
    expect(response.body).toMatchObject({
      ...derived,
      originalKey: metadata.storageKey,
      resultKey: derived.processedKey,
      processingStatus: ImageStatus.DONE,
    });

    const spec = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    const responses = spec.paths['/api/images/{id}'].get?.responses;
    expect(responses).toHaveProperty('403');
    expect(responses).toHaveProperty('404');
    expect(responses?.['200']).toMatchObject({
      content: {
        'application/json': {
          schema: {
            example: expect.objectContaining({
              resultKey: derived.processedKey,
            }),
            properties: expect.objectContaining(
              Object.fromEntries(
                Object.keys(response.body).map((field) => [
                  field,
                  expect.any(Object),
                ]),
              ),
            ),
          },
        },
      },
    });
  });

  it('retorna 403 para outro usuário e 401 sem token', async () => {
    await get()
      .auth(token(new Types.ObjectId()), { type: 'bearer' })
      .expect(403);
    await get().expect(401);
  });

  it('retorna 404 para um ID desconhecido ou inválido', async () => {
    findOne.mockResolvedValue(null);
    await get(new Types.ObjectId().toHexString())
      .auth(token(), { type: 'bearer' })
      .expect(404);
    await get('invalid-id').auth(token(), { type: 'bearer' }).expect(404);
    expect(findOne).toHaveBeenCalledTimes(1);
  });
});
