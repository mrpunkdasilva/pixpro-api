process.env.BCRYPT_COST = '4';

import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';
import { EventPublisher } from '../events/event-publisher';
import { InMemoryEventPublisher } from '../events/in-memory-event-publisher';
import { Project, ProjectDocument } from './schemas/project.schema';
import { Batch, BatchDocument } from '../batches/schemas/batch.schema';
import { BatchStatus } from '../batches/enums/batch.status.enum';
import { Image, ImageDocument } from '../images/schemas/image.schema';
import {
  ProjectFolder,
  ProjectFolderDocument,
} from './schemas/project-folder.schema';

const IP = '127.0.0.29';
const OWNER_EMAIL = 'ana@projects-delete.test';
const OTHER_EMAIL = 'bruno@projects-delete.test';
const EMAIL_FILTER = { email: /@projects-delete\.test$/ };
const PASSWORD = 'Senha1234';

describe('DELETE /api/projects/:id (integração)', () => {
  let ctx: AuthIntegrationApp;
  let projectModel: Model<ProjectDocument>;
  let batchModel: Model<BatchDocument>;
  let folderModel: Model<ProjectFolderDocument>;
  let imageModel: Model<ImageDocument>;
  let publisher: InMemoryEventPublisher;
  let ownerId: string;
  let otherId: string;
  let ownerToken: string;
  let otherToken: string;

  const auth = (token = ownerToken) => ({
    Authorization: `Bearer ${token}`,
  });

  const registerAndLogin = async (
    name: string,
    email: string,
  ): Promise<{ id: string; token: string }> => {
    const registered = await ctx.post('/api/auth/register', {
      name,
      email,
      password: PASSWORD,
    });
    expect(registered.status).toBe(201);

    const logged = await ctx.post('/api/auth/login', {
      email,
      password: PASSWORD,
    });
    expect(logged.status).toBe(200);

    return { id: registered.body.id, token: logged.body.accessToken };
  };

  const createProject = async (token = ownerToken) => {
    const res = await request(ctx.url)
      .post('/api/projects')
      .set(auth(token))
      .send({ name: 'Projeto original', description: 'Descrição original' });

    expect(res.status).toBe(201);
    publisher.clear();
    return res.body;
  };

  const createBatch = async (
    projectId: string,
    status: BatchStatus,
    tokenOwnerId = ownerId,
  ) =>
    new batchModel({
      projectId: new Types.ObjectId(projectId),
      ownerId: new Types.ObjectId(tokenOwnerId),
      effects: ['enhance'],
      status,
      total: 1,
    }).save();

  const createFolder = async (projectId: string): Promise<string> => {
    const res = await request(ctx.url)
      .post(`/api/projects/${projectId}/folders`)
      .set(auth())
      .send({ name: 'Favoritas' });
    expect(res.status).toBe(201);
    return res.body.id;
  };

  const createImage = async (
    projectId: string,
    batchId: string,
    tokenOwnerId = ownerId,
    folderId?: string,
  ) =>
    new imageModel({
      projectId: new Types.ObjectId(projectId),
      batchId: new Types.ObjectId(batchId),
      folderId: folderId ? new Types.ObjectId(folderId) : null,
      ownerId: new Types.ObjectId(tokenOwnerId),
      originalName: 'foto.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      storageKey: `projects/${projectId}/original.jpg`,
      url: 'https://cdn.test/original.jpg',
    }).save();

  const removeProject = (
    id: string,
    body?: object,
    token = ownerToken,
  ): request.Test => {
    const req = request(ctx.url).delete(`/api/projects/${id}`).set(auth(token));
    return body ? req.send(body) : req;
  };

  const listGallery = (token = ownerToken) =>
    request(ctx.url).get('/api/images').set(auth(token));

  const ownerIds = () => [
    new Types.ObjectId(ownerId),
    new Types.ObjectId(otherId),
  ];

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    projectModel = ctx.app.get<Model<ProjectDocument>>(
      getModelToken(Project.name),
    );
    batchModel = ctx.app.get<Model<BatchDocument>>(getModelToken(Batch.name));
    folderModel = ctx.app.get<Model<ProjectFolderDocument>>(
      getModelToken(ProjectFolder.name),
    );
    imageModel = ctx.app.get<Model<ImageDocument>>(getModelToken(Image.name));
    await folderModel.init();
    publisher = ctx.app.get<InMemoryEventPublisher>(EventPublisher, {
      strict: false,
    });

    await ctx.redis.del(
      `rl:register:ip:${IP}`,
      `login:fail:ip:${IP}`,
      `login:fail:email:${OWNER_EMAIL}`,
      `login:fail:email:${OTHER_EMAIL}`,
    );

    const owner = await registerAndLogin('Ana Silva', OWNER_EMAIL);
    const other = await registerAndLogin('Bruno Souza', OTHER_EMAIL);
    ownerId = owner.id;
    ownerToken = owner.token;
    otherId = other.id;
    otherToken = other.token;
  });

  beforeEach(async () => {
    await Promise.all([
      projectModel.deleteMany({ ownerId: { $in: ownerIds() } }),
      batchModel.deleteMany({ ownerId: { $in: ownerIds() } }),
      folderModel.deleteMany({ ownerId: { $in: ownerIds() } }),
      imageModel.deleteMany({ ownerId: { $in: ownerIds() } }),
    ]);
    publisher.clear();
  });

  afterAll(async () => {
    if (!ctx) return;
    try {
      await Promise.all([
        projectModel?.deleteMany({ ownerId: { $in: ownerIds() } }),
        batchModel?.deleteMany({ ownerId: { $in: ownerIds() } }),
        folderModel?.deleteMany({ ownerId: { $in: ownerIds() } }),
        imageModel?.deleteMany({ ownerId: { $in: ownerIds() } }),
      ]);
      await ctx.userModel.deleteMany(EMAIL_FILTER);
      await ctx.redis.del(
        `rl:register:ip:${IP}`,
        `login:fail:ip:${IP}`,
        `login:fail:email:${OWNER_EMAIL}`,
        `login:fail:email:${OTHER_EMAIL}`,
      );
    } finally {
      await ctx.app.close();
    }
  });

  it('exige o nome digitado quando o projeto contém imagens', async () => {
    const created = await createProject();
    const batch = await createBatch(created.id, BatchStatus.QUEUED);
    const image = await createImage(created.id, batch._id.toString());

    const res = await removeProject(created.id);

    expect(res.status).toBe(400);
    expect(await projectModel.findById(created.id)).toMatchObject({
      deleted: false,
    });
    expect(await batchModel.findById(batch._id)).toMatchObject({
      status: BatchStatus.QUEUED,
    });
    expect(await imageModel.findById(image._id)).toMatchObject({
      projectId: new Types.ObjectId(created.id),
    });
    expect(publisher.published).toEqual([]);
  });

  it('cancela jobs, desassocia imagens, mantém a galeria e publica project.deleted', async () => {
    const created = await createProject();
    const queued = await createBatch(created.id, BatchStatus.QUEUED);
    const processing = await createBatch(created.id, BatchStatus.PROCESSING);
    const completed = await createBatch(created.id, BatchStatus.COMPLETED);
    const folderId = await createFolder(created.id);
    const queuedImage = await createImage(created.id, queued._id.toString());
    const processingImage = await createImage(
      created.id,
      processing._id.toString(),
    );
    const completedImage = await createImage(
      created.id,
      completed._id.toString(),
      ownerId,
      folderId,
    );
    expect(await imageModel.findById(completedImage._id)).toMatchObject({
      folderId: new Types.ObjectId(folderId),
    });

    const res = await removeProject(created.id, {
      confirmation: 'Projeto original',
    });

    expect(res.status).toBe(204);
    expect(await projectModel.findById(created.id)).toMatchObject({
      deleted: true,
      coverImageId: null,
    });
    expect((await projectModel.findById(created.id))?.deletedAt).toBeInstanceOf(
      Date,
    );

    expect(await batchModel.findById(queued._id)).toMatchObject({
      status: BatchStatus.CANCELLED,
    });
    expect(await batchModel.findById(processing._id)).toMatchObject({
      status: BatchStatus.CANCELLED,
    });
    expect(await batchModel.findById(completed._id)).toMatchObject({
      status: BatchStatus.COMPLETED,
    });

    for (const image of [queuedImage, processingImage, completedImage]) {
      expect(await imageModel.findById(image._id)).toMatchObject({
        projectId: null,
        batchId: null,
        folderId: null,
        storageKey: image.storageKey,
        url: image.url,
      });
    }

    const gallery = await listGallery();
    expect(gallery.status).toBe(200);
    expect(gallery.body.items.map((item: { _id: string }) => item._id)).toEqual(
      expect.arrayContaining([
        queuedImage._id.toString(),
        processingImage._id.toString(),
        completedImage._id.toString(),
      ]),
    );

    expect(publisher.published).toEqual([
      {
        topic: 'projects',
        payload: {
          type: 'project.deleted',
          projectId: created.id,
          ownerId,
          name: 'Projeto original',
        },
      },
    ]);
  });

  it('é idempotente ao repetir a exclusão', async () => {
    const created = await createProject();
    const batch = await createBatch(created.id, BatchStatus.QUEUED);
    await createImage(created.id, batch._id.toString());

    const first = await removeProject(created.id, {
      confirmation: 'Projeto original',
    });
    const second = await removeProject(created.id);

    expect(first.status).toBe(204);
    expect(second.status).toBe(204);
    expect(publisher.published).toHaveLength(1);
  });

  it('retorna 403 e não altera o projeto quando outro usuário tenta excluir', async () => {
    const created = await createProject();
    const batch = await createBatch(created.id, BatchStatus.QUEUED);
    const image = await createImage(created.id, batch._id.toString());

    const res = await removeProject(
      created.id,
      { confirmation: 'Projeto original' },
      otherToken,
    );

    expect(res.status).toBe(403);
    expect(await projectModel.findById(created.id)).toMatchObject({
      deleted: false,
    });
    expect(await batchModel.findById(batch._id)).toMatchObject({
      status: BatchStatus.QUEUED,
    });
    expect(await imageModel.findById(image._id)).toMatchObject({
      projectId: new Types.ObjectId(created.id),
    });
    expect(publisher.published).toEqual([]);
  });

  it('exclui projeto sem imagens sem confirmação', async () => {
    const created = await createProject();

    const res = await removeProject(created.id);

    expect(res.status).toBe(204);
    expect(await projectModel.findById(created.id)).toMatchObject({
      deleted: true,
    });
    expect(publisher.published).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ type: 'project.deleted' }),
      }),
    ]);
  });
});
