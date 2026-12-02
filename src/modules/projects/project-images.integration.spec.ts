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
import { Image, ImageDocument } from '../images/schemas/image.schema';
import { Role } from '../users/enums/role.enum';

const IP = '127.0.0.30';
const OWNER_EMAIL = 'ana@projects-images.test';
const OTHER_EMAIL = 'bruno@projects-images.test';
const ADMIN_EMAIL = 'carla@projects-images.test';
const EMAIL_FILTER = { email: /@projects-images\.test$/ };
const PASSWORD = 'Senha1234';

describe('POST /api/projects/:id/images (integração)', () => {
  let ctx: AuthIntegrationApp;
  let projectModel: Model<ProjectDocument>;
  let imageModel: Model<ImageDocument>;
  let publisher: InMemoryEventPublisher;
  let ownerId: string;
  let otherId: string;
  let ownerToken: string;
  let otherToken: string;
  let adminToken: string;
  let imageSequence = 0;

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

  const registerAdmin = async (): Promise<string> => {
    await registerAndLogin('Carla Souza', ADMIN_EMAIL);
    await ctx.userModel.updateOne(
      { email: ADMIN_EMAIL },
      { $set: { roles: [Role.ADMIN] } },
    );
    const logged = await ctx.post('/api/auth/login', {
      email: ADMIN_EMAIL,
      password: PASSWORD,
    });
    expect(logged.status).toBe(200);
    return logged.body.accessToken as string;
  };

  const createProject = async (token = ownerToken) => {
    const res = await request(ctx.url)
      .post('/api/projects')
      .set(auth(token))
      .send({ name: 'Projeto de imagens' });

    expect(res.status).toBe(201);
    publisher.clear();
    return res.body;
  };

  const createImage = async (
    tokenOwnerId = ownerId,
    projectId?: string,
  ): Promise<ImageDocument> => {
    imageSequence += 1;
    return new imageModel({
      projectId: projectId ? new Types.ObjectId(projectId) : null,
      ownerId: new Types.ObjectId(tokenOwnerId),
      originalName: `foto-${imageSequence}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      storageKey: `projects/images/original-${imageSequence}.jpg`,
      url: `https://cdn.test/original-${imageSequence}.jpg`,
    }).save();
  };

  const insertProjectImages = async (
    projectId: string,
    count: number,
  ): Promise<string[]> => {
    const images = await imageModel.insertMany(
      Array.from({ length: count }, (_, index) => ({
        projectId: new Types.ObjectId(projectId),
        ownerId: new Types.ObjectId(ownerId),
        originalName: `ordem-${index}.jpg`,
        mimeType: 'image/jpeg',
        sizeBytes: 1024,
        storageKey: `projects/order/${projectId}-${index}.jpg`,
        url: `https://cdn.test/order-${index}.jpg`,
      })),
    );
    return images.map((image) => image._id.toString());
  };

  const addImages = async (
    projectId: string,
    imageIds: string[],
    token = ownerToken,
  ) =>
    request(ctx.url)
      .post(`/api/projects/${projectId}/images`)
      .set(auth(token))
      .send({ imageIds });

  const ownerIds = () => [
    new Types.ObjectId(ownerId),
    new Types.ObjectId(otherId),
  ];

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    projectModel = ctx.app.get<Model<ProjectDocument>>(
      getModelToken(Project.name),
    );
    imageModel = ctx.app.get<Model<ImageDocument>>(getModelToken(Image.name));
    publisher = ctx.app.get<InMemoryEventPublisher>(EventPublisher, {
      strict: false,
    });

    await ctx.redis.del(
      `rl:register:ip:${IP}`,
      `login:fail:ip:${IP}`,
      `login:fail:email:${OWNER_EMAIL}`,
      `login:fail:email:${OTHER_EMAIL}`,
      `login:fail:email:${ADMIN_EMAIL}`,
    );

    const owner = await registerAndLogin('Ana Silva', OWNER_EMAIL);
    const other = await registerAndLogin('Bruno Souza', OTHER_EMAIL);
    ownerId = owner.id;
    ownerToken = owner.token;
    otherId = other.id;
    otherToken = other.token;
    adminToken = await registerAdmin();
  });

  beforeEach(async () => {
    await Promise.all([
      projectModel.deleteMany({ ownerId: { $in: ownerIds() } }),
      imageModel.deleteMany({ ownerId: { $in: ownerIds() } }),
    ]);
    publisher.clear();
  });

  afterAll(async () => {
    if (!ctx) return;
    try {
      await Promise.all([
        projectModel?.deleteMany({ ownerId: { $in: ownerIds() } }),
        imageModel?.deleteMany({ ownerId: { $in: ownerIds() } }),
      ]);
      await ctx.userModel.deleteMany(EMAIL_FILTER);
      await ctx.redis.del(
        `rl:register:ip:${IP}`,
        `login:fail:ip:${IP}`,
        `login:fail:email:${OWNER_EMAIL}`,
        `login:fail:email:${OTHER_EMAIL}`,
        `login:fail:email:${ADMIN_EMAIL}`,
      );
    } finally {
      await ctx.app.close();
    }
  });

  it('adiciona várias imagens próprias, retorna a contagem e publica o evento', async () => {
    const project = await createProject();
    const first = await createImage();
    const second = await createImage();
    const third = await createImage();

    const res = await addImages(project.id, [
      first._id.toString(),
      second._id.toString(),
      third._id.toString(),
    ]);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      projectId: project.id,
      imageCount: 3,
    });

    for (const image of [first, second, third]) {
      expect(await imageModel.findById(image._id)).toMatchObject({
        projectId: new Types.ObjectId(project.id),
      });
    }

    expect(publisher.published).toEqual([
      {
        topic: 'projects',
        payload: {
          type: 'project.images_added',
          projectId: project.id,
          ownerId,
          imageIds: [
            first._id.toString(),
            second._id.toString(),
            third._id.toString(),
          ],
          imageCount: 3,
        },
      },
    ]);
  });

  it('rejeita imagem já presente no projeto e informa o id duplicado', async () => {
    const project = await createProject();
    const duplicate = await createImage(ownerId, project.id);
    const newImage = await createImage();

    const res = await addImages(project.id, [
      duplicate._id.toString(),
      newImage._id.toString(),
    ]);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain(duplicate._id.toString());
    expect(await imageModel.findById(newImage._id)).toMatchObject({
      projectId: null,
    });
    expect(
      await imageModel.countDocuments({
        projectId: new Types.ObjectId(project.id),
      }),
    ).toBe(1);
    expect(publisher.published).toEqual([]);
  });

  it('retorna 403 ao adicionar imagem de outro usuário sem alterar nada', async () => {
    const project = await createProject();
    const foreignImage = await createImage(otherId);

    const res = await addImages(project.id, [foreignImage._id.toString()]);

    expect(res.status).toBe(403);
    expect(await imageModel.findById(foreignImage._id)).toMatchObject({
      projectId: null,
    });
    expect(publisher.published).toEqual([]);
  });

  it('retorna 403 ao adicionar em projeto de outro usuário', async () => {
    const project = await createProject();
    const image = await createImage();

    const res = await addImages(project.id, [image._id.toString()], otherToken);

    expect(res.status).toBe(403);
    expect(await imageModel.findById(image._id)).toMatchObject({
      projectId: null,
    });
    expect(publisher.published).toEqual([]);
  });

  it('retorna 400 ao ultrapassar o limite de 200 imagens', async () => {
    const project = await createProject();
    const projectId = new Types.ObjectId(project.id);
    await imageModel.insertMany(
      Array.from({ length: 200 }, (_, index) => ({
        projectId,
        ownerId: new Types.ObjectId(ownerId),
        originalName: `existente-${index}.jpg`,
        mimeType: 'image/jpeg',
        sizeBytes: 1024,
        storageKey: `projects/limit/original-${index}.jpg`,
        url: `https://cdn.test/limit-${index}.jpg`,
      })),
    );
    const newImage = await createImage();

    const res = await addImages(project.id, [newImage._id.toString()]);

    expect(res.status).toBe(400);
    expect(await imageModel.findById(newImage._id)).toMatchObject({
      projectId: null,
    });
    expect(
      await imageModel.countDocuments({
        projectId,
        deleted: false,
      }),
    ).toBe(200);
    expect(publisher.published).toEqual([]);
  });

  it('define, lista e remove a capa do projeto', async () => {
    const project = await createProject();
    const second = await createImage(ownerId, project.id);

    const set = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth())
      .send({ imageId: second._id.toString() });

    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({
      id: project.id,
      coverImageId: second._id.toString(),
      coverUrl: second.url,
    });

    const listed = await request(ctx.url)
      .get('/api/projects')
      .set(auth())
      .query({ limit: 100 });
    expect(listed.status).toBe(200);
    expect(
      listed.body.items.find((item: { id: string }) => item.id === project.id),
    ).toMatchObject({
      coverImageId: second._id.toString(),
      coverUrl: second.url,
    });

    const cleared = await request(ctx.url)
      .delete(`/api/projects/${project.id}/cover`)
      .set(auth());
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({
      id: project.id,
      coverImageId: null,
      coverUrl: null,
    });
    expect(
      await projectModel.findById(project.id).select('coverImageId'),
    ).toMatchObject({ coverImageId: null });
  });

  it('limpa a capa com imageId null e rejeita payload inválido', async () => {
    const project = await createProject();
    const image = await createImage(ownerId, project.id);

    const set = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth())
      .send({ imageId: image._id.toString() });
    expect(set.status).toBe(200);

    const cleared = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth())
      .send({ imageId: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({
      id: project.id,
      coverImageId: null,
      coverUrl: null,
    });
    expect(
      await projectModel.findById(project.id).select('coverImageId'),
    ).toMatchObject({ coverImageId: null });

    const missing = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth())
      .send({});
    expect(missing.status).toBe(400);

    const invalid = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth())
      .send({ imageId: 'invalido' });
    expect(invalid.status).toBe(400);
  });

  it('move a capa para a primeira imagem restante ao excluir a capa', async () => {
    const project = await createProject();
    const first = await createImage();
    const second = await createImage();
    const third = await createImage();
    await addImages(project.id, [
      first._id.toString(),
      second._id.toString(),
      third._id.toString(),
    ]);

    const set = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth())
      .send({ imageId: third._id.toString() });
    expect(set.status).toBe(200);

    const removed = await request(ctx.url)
      .delete(`/api/images/${third._id.toString()}`)
      .set(auth());
    expect(removed.status).toBe(204);

    const projectAfter = await request(ctx.url)
      .get(`/api/projects/${project.id}`)
      .set(auth());
    expect(projectAfter.status).toBe(200);
    expect(projectAfter.body).toMatchObject({
      coverImageId: first._id.toString(),
      coverUrl: first.url,
    });
  });

  it('rejeita capa de imagem de outro projeto ou de outro usuário', async () => {
    const project = await createProject();
    const otherProject = await createProject();
    const foreignProjectImage = await createImage(ownerId, otherProject.id);
    const foreignUserImage = await createImage(otherId, project.id);

    const wrongProject = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth())
      .send({ imageId: foreignProjectImage._id.toString() });
    expect(wrongProject.status).toBe(400);

    const wrongUser = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth(otherToken))
      .send({ imageId: foreignUserImage._id.toString() });
    expect(wrongUser.status).toBe(403);
  });

  it('permite que ADMIN limpe a capa com imageId null', async () => {
    const project = await createProject();
    const image = await createImage(ownerId, project.id);

    const set = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth())
      .send({ imageId: image._id.toString() });
    expect(set.status).toBe(200);

    const cleared = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth(adminToken))
      .send({ imageId: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({
      id: project.id,
      coverImageId: null,
      coverUrl: null,
    });
    expect(
      await projectModel.findById(project.id).select('coverImageId'),
    ).toMatchObject({ coverImageId: null });
  });

  it('permite que ADMIN limpe a capa pelo alias DELETE', async () => {
    const project = await createProject();
    const image = await createImage(ownerId, project.id);

    const set = await request(ctx.url)
      .patch(`/api/projects/${project.id}/cover`)
      .set(auth())
      .send({ imageId: image._id.toString() });
    expect(set.status).toBe(200);

    const cleared = await request(ctx.url)
      .delete(`/api/projects/${project.id}/cover`)
      .set(auth(adminToken));
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({
      id: project.id,
      coverImageId: null,
      coverUrl: null,
    });
    expect(
      await projectModel.findById(project.id).select('coverImageId'),
    ).toMatchObject({ coverImageId: null });
  });

  it('persiste a ordem das imagens e rejeita listas incompletas', async () => {
    const project = await createProject();
    const first = await createImage();
    const second = await createImage();
    const third = await createImage();
    const added = await addImages(project.id, [
      first._id.toString(),
      second._id.toString(),
      third._id.toString(),
    ]);
    expect(added.status).toBe(200);

    const orderedIds = [
      third._id.toString(),
      first._id.toString(),
      second._id.toString(),
    ];
    const reordered = await request(ctx.url)
      .patch(`/api/projects/${project.id}/images/order`)
      .set(auth())
      .send({ imageIds: orderedIds });

    expect(reordered.status).toBe(204);

    const gallery = await request(ctx.url)
      .get('/api/images')
      .set(auth())
      .query({ projectId: project.id, limit: 100 });
    expect(gallery.status).toBe(200);
    expect(gallery.body.items.map((item: { _id: string }) => item._id)).toEqual(
      orderedIds,
    );
    expect(
      gallery.body.items.map((item: { position: number }) => item.position),
    ).toEqual([0, 1, 2]);

    const incomplete = await request(ctx.url)
      .patch(`/api/projects/${project.id}/images/order`)
      .set(auth())
      .send({ imageIds: [third._id.toString()] });
    expect(incomplete.status).toBe(400);

    const forbidden = await request(ctx.url)
      .patch(`/api/projects/${project.id}/images/order`)
      .set(auth(otherToken))
      .send({ imageIds: orderedIds });
    expect(forbidden.status).toBe(403);
  });

  it('rejeita id duplicado na ordem das imagens', async () => {
    const project = await createProject();
    const first = await createImage();
    const second = await createImage();
    await addImages(project.id, [first._id.toString(), second._id.toString()]);
    const firstPosition = (await imageModel.findById(first._id).lean())
      ?.position;
    const secondPosition = (await imageModel.findById(second._id).lean())
      ?.position;

    const res = await request(ctx.url)
      .patch(`/api/projects/${project.id}/images/order`)
      .set(auth())
      .send({ imageIds: [first._id.toString(), first._id.toString()] });

    expect(res.status).toBe(400);
    expect((await imageModel.findById(first._id).lean())?.position).toBe(
      firstPosition,
    );
    expect((await imageModel.findById(second._id).lean())?.position).toBe(
      secondPosition,
    );
  });

  it('rejeita id de imagem de outro projeto na ordem', async () => {
    const project = await createProject();
    const otherProject = await createProject();
    const ownImage = await createImage();
    const foreignImage = await createImage(ownerId, otherProject.id);
    await addImages(project.id, [ownImage._id.toString()]);
    await addImages(otherProject.id, [foreignImage._id.toString()]);

    const res = await request(ctx.url)
      .patch(`/api/projects/${project.id}/images/order`)
      .set(auth())
      .send({ imageIds: [foreignImage._id.toString()] });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(
      'A ordem deve incluir todas as imagens ativas do projeto.',
    );
    expect(await imageModel.findById(foreignImage._id).lean()).toMatchObject({
      projectId: new Types.ObjectId(otherProject.id),
      position: 0,
    });
  });

  it('aceita a ordenação com 200 imagens', async () => {
    const project = await createProject();
    const ids = await insertProjectImages(project.id, 200);
    const orderedIds = [...ids].reverse();

    const reordered = await request(ctx.url)
      .patch(`/api/projects/${project.id}/images/order`)
      .set(auth())
      .send({ imageIds: orderedIds });

    expect(reordered.status).toBe(204);
    expect(await imageModel.findById(orderedIds[0]).lean()).toMatchObject({
      position: 0,
    });
    expect(await imageModel.findById(orderedIds[199]).lean()).toMatchObject({
      position: 199,
    });
    expect(
      await imageModel.countDocuments({
        projectId: new Types.ObjectId(project.id),
        position: 199,
      }),
    ).toBe(1);
  });

  it('rejeita a ordenação com 201 imagens', async () => {
    const project = await createProject();
    const ids = await insertProjectImages(project.id, 201);

    const res = await request(ctx.url)
      .patch(`/api/projects/${project.id}/images/order`)
      .set(auth())
      .send({ imageIds: ids });

    expect(res.status).toBe(400);
    expect(
      await imageModel.countDocuments({
        projectId: new Types.ObjectId(project.id),
        position: 0,
      }),
    ).toBe(201);
  });

  it('permite que ADMIN reordene as imagens do projeto', async () => {
    const project = await createProject();
    const first = await createImage();
    const second = await createImage();
    await addImages(project.id, [first._id.toString(), second._id.toString()]);
    const orderedIds = [second._id.toString(), first._id.toString()];

    const reordered = await request(ctx.url)
      .patch(`/api/projects/${project.id}/images/order`)
      .set(auth(adminToken))
      .send({ imageIds: orderedIds });

    expect(reordered.status).toBe(204);
    expect(await imageModel.findById(orderedIds[0]).lean()).toMatchObject({
      position: 0,
    });
    expect(await imageModel.findById(orderedIds[1]).lean()).toMatchObject({
      position: 1,
    });
  });
});
