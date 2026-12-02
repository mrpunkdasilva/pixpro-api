process.env.BCRYPT_COST = '4';

import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import request from 'supertest';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';
import { Image, ImageDocument } from '../images/schemas/image.schema';
import { Role } from '../users/enums/role.enum';
import {
  ProjectFolder,
  ProjectFolderDocument,
} from './schemas/project-folder.schema';
import { Project, ProjectDocument } from './schemas/project.schema';

const IP = '127.0.0.31';
const OWNER_EMAIL = 'ana@project-folders.test';
const OTHER_EMAIL = 'bruno@project-folders.test';
const ADMIN_EMAIL = 'carla@project-folders.test';
const EMAIL_FILTER = { email: /@project-folders\.test$/ };
const PASSWORD = 'Senha1234';

describe('Pastas de projeto (integração)', () => {
  let ctx: AuthIntegrationApp;
  let projectModel: Model<ProjectDocument>;
  let folderModel: Model<ProjectFolderDocument>;
  let imageModel: Model<ImageDocument>;
  let ownerId: string;
  let otherId: string;
  let ownerToken: string;
  let otherToken: string;
  let adminToken: string;
  let imageSequence = 0;

  const auth = (token = ownerToken) => ({ Authorization: `Bearer ${token}` });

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
      .send({ name: 'Projeto com pastas' });

    expect(res.status).toBe(201);
    return res.body;
  };

  const createFolder = async (
    projectId: string,
    name: string,
    token = ownerToken,
  ) =>
    request(ctx.url)
      .post(`/api/projects/${projectId}/folders`)
      .set(auth(token))
      .send({ name });

  const createImage = async (
    projectId: string,
    folderId: string | null = null,
  ): Promise<ImageDocument> => {
    imageSequence += 1;
    return new imageModel({
      projectId: new Types.ObjectId(projectId),
      folderId: folderId ? new Types.ObjectId(folderId) : null,
      ownerId: new Types.ObjectId(ownerId),
      originalName: `foto-${imageSequence}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 1024,
      storageKey: `project-folders/original-${imageSequence}.jpg`,
      url: `https://cdn.test/project-folders-${imageSequence}.jpg`,
    }).save();
  };

  const ownerIds = () => [
    new Types.ObjectId(ownerId),
    new Types.ObjectId(otherId),
  ];

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    projectModel = ctx.app.get<Model<ProjectDocument>>(
      getModelToken(Project.name),
    );
    folderModel = ctx.app.get<Model<ProjectFolderDocument>>(
      getModelToken(ProjectFolder.name),
    );
    imageModel = ctx.app.get<Model<ImageDocument>>(getModelToken(Image.name));
    await folderModel.init();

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

  const projectIds = async (): Promise<Types.ObjectId[]> => {
    const projects = await projectModel
      .find({ ownerId: { $in: ownerIds() } })
      .select('_id');
    return projects.map((project) => project._id);
  };

  beforeEach(async () => {
    const ids = await projectIds();
    await Promise.all([
      projectModel.deleteMany({ ownerId: { $in: ownerIds() } }),
      folderModel.deleteMany({ projectId: { $in: ids } }),
      imageModel.deleteMany({ ownerId: { $in: ownerIds() } }),
    ]);
  });

  afterAll(async () => {
    if (!ctx) return;
    try {
      const ids = await projectIds();
      await Promise.all([
        projectModel.deleteMany({ ownerId: { $in: ownerIds() } }),
        folderModel.deleteMany({ projectId: { $in: ids } }),
        imageModel.deleteMany({ ownerId: { $in: ownerIds() } }),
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

  it('cria, lista e renomeia pastas do proprietário', async () => {
    const project = await createProject();

    const created = await createFolder(project.id, '  Favoritas  ');
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      projectId: project.id,
      name: 'Favoritas',
    });
    expect(await folderModel.findById(created.body.id).lean()).toMatchObject({
      ownerId: new Types.ObjectId(ownerId),
    });

    const renamed = await request(ctx.url)
      .patch(`/api/projects/${project.id}/folders/${created.body.id}`)
      .set(auth())
      .send({ name: 'Melhores' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({
      id: created.body.id,
      name: 'Melhores',
    });

    const listed = await request(ctx.url)
      .get(`/api/projects/${project.id}/folders`)
      .set(auth());
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual([
      expect.objectContaining({ id: created.body.id, name: 'Melhores' }),
    ]);
  });

  it('rejeita nome duplicado após trim e ignorando caixa', async () => {
    const project = await createProject();
    const first = await createFolder(project.id, 'Favoritas');
    expect(first.status).toBe(201);

    const duplicate = await createFolder(project.id, '  favoritas ');
    expect(duplicate.status).toBe(409);
    expect(
      await folderModel.countDocuments({
        projectId: new Types.ObjectId(project.id),
      }),
    ).toBe(1);
  });

  it('permite renomear a pasta para o mesmo nome atual', async () => {
    const project = await createProject();
    const folder = await createFolder(project.id, 'Favoritas');

    const renamed = await request(ctx.url)
      .patch(`/api/projects/${project.id}/folders/${folder.body.id}`)
      .set(auth())
      .send({ name: 'Favoritas' });

    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe('Favoritas');
  });

  it('retorna 403 para outro usuário ao tentar gerenciar pastas', async () => {
    const project = await createProject();
    const folder = await createFolder(project.id, 'Favoritas');
    const image = await createImage(project.id);

    const create = await createFolder(project.id, 'Outra', otherToken);
    expect(create.status).toBe(403);

    const rename = await request(ctx.url)
      .patch(`/api/projects/${project.id}/folders/${folder.body.id}`)
      .set(auth(otherToken))
      .send({ name: 'Invadida' });
    expect(rename.status).toBe(403);

    const remove = await request(ctx.url)
      .delete(`/api/projects/${project.id}/folders/${folder.body.id}`)
      .set(auth(otherToken));
    expect(remove.status).toBe(403);

    const move = await request(ctx.url)
      .patch(
        `/api/projects/${project.id}/images/${image._id.toString()}/folder`,
      )
      .set(auth(otherToken))
      .send({ folderId: folder.body.id });
    expect(move.status).toBe(403);

    const canonicalMove = await request(ctx.url)
      .patch(`/api/images/${image._id.toString()}/folder`)
      .set(auth(otherToken))
      .send({ folderId: folder.body.id });
    expect(canonicalMove.status).toBe(403);
  });

  it('move imagens para a pasta e de volta para a raiz do projeto', async () => {
    const project = await createProject();
    const folder = await createFolder(project.id, 'Favoritas');
    const image = await createImage(project.id);

    const moved = await request(ctx.url)
      .patch(
        `/api/projects/${project.id}/images/${image._id.toString()}/folder`,
      )
      .set(auth())
      .send({ folderId: folder.body.id });
    expect(moved.status).toBe(200);
    expect(moved.body).toEqual({
      imageId: image._id.toString(),
      projectId: project.id,
      folderId: folder.body.id,
    });
    expect(await imageModel.findById(image._id).lean()).toMatchObject({
      folderId: new Types.ObjectId(folder.body.id),
    });

    const toRoot = await request(ctx.url)
      .patch(
        `/api/projects/${project.id}/images/${image._id.toString()}/folder`,
      )
      .set(auth())
      .send({ folderId: null });
    expect(toRoot.status).toBe(200);
    expect(toRoot.body.folderId).toBeNull();
    expect(await imageModel.findById(image._id).lean()).toMatchObject({
      folderId: null,
    });
  });

  it('move imagens pela rota canônica para a pasta e para a raiz', async () => {
    const project = await createProject();
    const folder = await createFolder(project.id, 'Favoritas');
    const image = await createImage(project.id);

    const moved = await request(ctx.url)
      .patch(`/api/images/${image._id.toString()}/folder`)
      .set(auth())
      .send({ folderId: folder.body.id });
    expect(moved.status).toBe(200);
    expect(moved.body).toEqual({
      imageId: image._id.toString(),
      projectId: project.id,
      folderId: folder.body.id,
    });
    expect(await imageModel.findById(image._id).lean()).toMatchObject({
      folderId: new Types.ObjectId(folder.body.id),
    });

    const toRoot = await request(ctx.url)
      .patch(`/api/images/${image._id.toString()}/folder`)
      .set(auth())
      .send({ folderId: null });
    expect(toRoot.status).toBe(200);
    expect(toRoot.body.folderId).toBeNull();
    expect(await imageModel.findById(image._id).lean()).toMatchObject({
      folderId: null,
    });
  });

  it('rejeita mover imagem para pasta de outro projeto', async () => {
    const project = await createProject();
    const otherProject = await createProject();
    const foreignFolder = await createFolder(otherProject.id, 'Favoritas');
    const image = await createImage(project.id);

    const res = await request(ctx.url)
      .patch(
        `/api/projects/${project.id}/images/${image._id.toString()}/folder`,
      )
      .set(auth())
      .send({ folderId: foreignFolder.body.id });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('A pasta pertence a outro projeto.');
    expect(await imageModel.findById(image._id).lean()).toMatchObject({
      folderId: null,
    });

    const canonical = await request(ctx.url)
      .patch(`/api/images/${image._id.toString()}/folder`)
      .set(auth())
      .send({ folderId: foreignFolder.body.id });
    expect(canonical.status).toBe(400);
    expect(canonical.body.message).toBe('A pasta pertence a outro projeto.');
    expect(await imageModel.findById(image._id).lean()).toMatchObject({
      folderId: null,
    });
  });

  it('permite que ADMIN crie, renomeie, mova e remova pastas', async () => {
    const project = await createProject();
    const created = await createFolder(project.id, 'Admin', adminToken);
    expect(created.status).toBe(201);

    const renamed = await request(ctx.url)
      .patch(`/api/projects/${project.id}/folders/${created.body.id}`)
      .set(auth(adminToken))
      .send({ name: 'Admin renomeada' });
    expect(renamed.status).toBe(200);

    const image = await createImage(project.id);
    const moved = await request(ctx.url)
      .patch(`/api/images/${image._id.toString()}/folder`)
      .set(auth(adminToken))
      .send({ folderId: created.body.id });
    expect(moved.status).toBe(200);

    const removed = await request(ctx.url)
      .delete(`/api/projects/${project.id}/folders/${created.body.id}`)
      .set(auth(adminToken));
    expect(removed.status).toBe(204);
    expect(await imageModel.findById(image._id).lean()).toMatchObject({
      folderId: null,
    });
  });

  it('permite que ADMIN mova imagem pela rota aninhada', async () => {
    const project = await createProject();
    const folder = await createFolder(project.id, 'Admin', adminToken);
    const image = await createImage(project.id);

    const moved = await request(ctx.url)
      .patch(
        `/api/projects/${project.id}/images/${image._id.toString()}/folder`,
      )
      .set(auth(adminToken))
      .send({ folderId: folder.body.id });

    expect(moved.status).toBe(200);
    expect(moved.body).toEqual({
      imageId: image._id.toString(),
      projectId: project.id,
      folderId: folder.body.id,
    });
    expect(await imageModel.findById(image._id).lean()).toMatchObject({
      folderId: new Types.ObjectId(folder.body.id),
    });
  });

  it('remove a pasta e move as imagens para a raiz do projeto', async () => {
    const project = await createProject();
    const folder = await createFolder(project.id, 'Favoritas');
    const image = await createImage(project.id, folder.body.id);

    const removed = await request(ctx.url)
      .delete(`/api/projects/${project.id}/folders/${folder.body.id}`)
      .set(auth());
    expect(removed.status).toBe(204);

    expect(await folderModel.findById(folder.body.id).lean()).toBeNull();
    expect(await imageModel.findById(image._id).lean()).toMatchObject({
      folderId: null,
    });
  });

  it('expõe folderId na listagem de imagens do projeto', async () => {
    const project = await createProject();
    const folder = await createFolder(project.id, 'Favoritas');
    const image = await createImage(project.id, folder.body.id);

    const res = await request(ctx.url)
      .get(`/api/images?projectId=${project.id}`)
      .set(auth());

    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({
        _id: image._id.toString(),
        folderId: folder.body.id,
      }),
    ]);
  });

  it('retorna 404 para projeto, pasta ou imagem inexistente', async () => {
    const project = await createProject();
    const folder = await createFolder(project.id, 'Favoritas');
    const missingProject = new Types.ObjectId().toString();
    const missingFolder = new Types.ObjectId().toString();
    const missingImage = new Types.ObjectId().toString();
    const image = await createImage(project.id);

    expect((await createFolder(missingProject, 'Favoritas')).status).toBe(404);

    const rename = await request(ctx.url)
      .patch(`/api/projects/${project.id}/folders/${missingFolder}`)
      .set(auth())
      .send({ name: folder.body.name });
    expect(rename.status).toBe(404);

    const move = await request(ctx.url)
      .patch(`/api/projects/${project.id}/images/${missingImage}/folder`)
      .set(auth())
      .send({ folderId: null });
    expect(move.status).toBe(404);

    const missingTarget = await request(ctx.url)
      .patch(
        `/api/projects/${project.id}/images/${image._id.toString()}/folder`,
      )
      .set(auth())
      .send({ folderId: missingFolder });
    expect(missingTarget.status).toBe(404);

    const canonicalMissingTarget = await request(ctx.url)
      .patch(`/api/images/${image._id.toString()}/folder`)
      .set(auth())
      .send({ folderId: missingFolder });
    expect(canonicalMissingTarget.status).toBe(404);
  });
});
