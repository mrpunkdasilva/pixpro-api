process.env.BCRYPT_COST = '4';
// Precisa existir antes de importar o app: o ConfigModule lê o ambiente na importação.
process.env.STORAGE_WEBHOOK_SECRET = 'integration-webhook-secret';

import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';
import { ImageFailureCode } from '../images/enums/image-failure-code.enum';
import { ImageStatus } from '../images/enums/image.status.enum';
import { Image, ImageDocument } from '../images/schemas/image.schema';
import { StorageProvider } from '../storage/storage-provider.interface';
import { STORAGE_PROVIDER } from '../storage/storage.tokens';
import { ImageExpirationJob } from './jobs/image-expiration.job';
import {
  StorageWebhookReceipt,
  StorageWebhookReceiptDocument,
} from './schemas/storage-webhook-receipt.schema';
import { computeStorageWebhookSignature } from './webhook/storage-webhook.signature';

const IP = '127.0.0.48';
const EMAIL = 'foto@storage-lifecycle.test';
const PASSWORD = 'Senha1234';
const SECRET = process.env.STORAGE_WEBHOOK_SECRET as string;
const WEBHOOK = '/api/storage/webhooks';
const HOUR = 60 * 60 * 1000;

describe('Storage webhooks e job de expiração (integração)', () => {
  let ctx: AuthIntegrationApp;
  let imageModel: Model<ImageDocument>;
  let receiptModel: Model<StorageWebhookReceiptDocument>;
  let storage: StorageProvider;
  let job: ImageExpirationJob;
  let ownerId: string;
  let token: string;
  let startedAt: Date;

  const rateLimitKeys = () => [
    `rl:register:ip:${IP}`,
    `login:fail:ip:${IP}`,
    `login:fail:email:${EMAIL}`,
  ];

  // Corpo enviado como string para que os bytes assinados sejam exatamente os recebidos.
  const sendWebhook = (
    payload: unknown,
    options: { secret?: string; timestamp?: number } = {},
  ) => {
    const raw = JSON.stringify(payload);
    const timestamp = String(
      options.timestamp ?? Math.floor(Date.now() / 1000),
    );
    const signature = computeStorageWebhookSignature(
      Buffer.from(raw),
      timestamp,
      options.secret ?? SECRET,
      'sha1',
    );
    return request(ctx.url)
      .post(WEBHOOK)
      .set('Content-Type', 'application/json')
      .set('X-Cld-Timestamp', timestamp)
      .set('X-Cld-Signature', signature)
      .send(raw);
  };

  // Payloads únicos por teste para não colidirem com recibos de outras execuções.
  const uploadPayload = (storageKey: string) => ({
    notification_type: 'upload',
    public_id: storageKey,
    request_id: randomUUID(),
  });
  const deletePayload = (storageKey: string) => ({
    notification_type: 'delete',
    resources: [{ public_id: storageKey, resource_type: 'raw' }],
    request_id: randomUUID(),
  });

  const createImage = async (overrides: Partial<Image> = {}) => {
    const storageKey = `lifecycle-test/${randomUUID()}.jpg`;
    return new imageModel({
      ownerId: new Types.ObjectId(ownerId),
      originalName: 'retrato.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 3,
      storageKey,
      url: `https://cdn.test/${storageKey}`,
      ...overrides,
    }).save();
  };

  // O timestamps do Mongoose sobrescreve createdAt/updatedAt; a coleção não.
  const backdate = (id: Types.ObjectId, fields: Record<string, Date>) =>
    imageModel.collection.updateOne({ _id: id }, { $set: fields });

  beforeAll(async () => {
    startedAt = new Date();
    ctx = await createAuthIntegrationApp(IP);
    imageModel = ctx.app.get<Model<ImageDocument>>(getModelToken(Image.name));
    receiptModel = ctx.app.get<Model<StorageWebhookReceiptDocument>>(
      getModelToken(StorageWebhookReceipt.name),
    );
    storage = ctx.app.get<StorageProvider>(STORAGE_PROVIDER);
    job = ctx.app.get(ImageExpirationJob);
    await Promise.all([imageModel.init(), receiptModel.init()]);
    await ctx.redis.del(...rateLimitKeys());

    const registered = await ctx.post('/api/auth/register', {
      name: 'Fotógrafa',
      email: EMAIL,
      password: PASSWORD,
    });
    expect(registered.status).toBe(201);
    const logged = await ctx.post('/api/auth/login', {
      email: EMAIL,
      password: PASSWORD,
    });
    expect(logged.status).toBe(200);
    ownerId = registered.body.id;
    token = logged.body.accessToken;
  });

  beforeEach(async () => {
    await imageModel.deleteMany({ ownerId: new Types.ObjectId(ownerId) });
  });

  afterAll(async () => {
    if (!ctx) return;
    try {
      await imageModel.deleteMany({ ownerId: new Types.ObjectId(ownerId) });
      await receiptModel.deleteMany({ receivedAt: { $gte: startedAt } });
      await ctx.userModel.deleteMany({ email: EMAIL });
      await ctx.redis.del(...rateLimitKeys());
    } finally {
      await ctx.app.close();
    }
  });

  describe('assinatura', () => {
    it.each([
      ['sem cabeçalhos', () => request(ctx.url).post(WEBHOOK).send({})],
      [
        'assinada com outro segredo',
        () =>
          sendWebhook(
            { notification_type: 'upload', public_id: 'x' },
            { secret: 'errado' },
          ),
      ],
      [
        'com timestamp antigo (replay)',
        () =>
          sendWebhook(
            { notification_type: 'upload', public_id: 'x' },
            { timestamp: Math.floor(Date.now() / 1000) - 3 * 3600 },
          ),
      ],
    ])('rejeita requisição %s com 401', async (_label, send) => {
      const res = await send();
      expect(res.status).toBe(401);
    });

    it('rejeita corpo alterado depois de assinado', async () => {
      const image = await createImage();
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = computeStorageWebhookSignature(
        Buffer.from(JSON.stringify(uploadPayload('outra-chave.jpg'))),
        timestamp,
        SECRET,
        'sha1',
      );

      const res = await request(ctx.url)
        .post(WEBHOOK)
        .set('Content-Type', 'application/json')
        .set('X-Cld-Timestamp', timestamp)
        .set('X-Cld-Signature', signature)
        .send(JSON.stringify(uploadPayload(image.storageKey)));

      expect(res.status).toBe(401);
      const stored = await imageModel.findById(image._id).lean();
      expect(stored?.storageConfirmedAt ?? null).toBeNull();
    });
  });

  describe('eventos de storage', () => {
    it('confirma o upload e trata reenvios de forma idempotente', async () => {
      const image = await createImage();
      const payload = uploadPayload(image.storageKey);

      const first = await sendWebhook(payload);
      expect(first.status).toBe(200);
      expect(first.body).toEqual({
        status: 'processed',
        notificationType: 'upload',
        results: [
          {
            kind: 'object.created',
            storageKey: image.storageKey,
            outcome: 'confirmed',
          },
        ],
      });
      const confirmedAt = (await imageModel.findById(image._id).lean())
        ?.storageConfirmedAt;
      expect(confirmedAt).toBeInstanceOf(Date);

      const replay = await sendWebhook(payload);
      expect(replay.status).toBe(200);
      expect(replay.body.status).toBe('duplicate');

      const sameEventNewDelivery = await sendWebhook(
        uploadPayload(image.storageKey),
      );
      expect(sameEventNewDelivery.body.results[0].outcome).toBe(
        'already_confirmed',
      );
      expect(
        (await imageModel.findById(image._id).lean())?.storageConfirmedAt,
      ).toEqual(confirmedAt);
    });

    it('marca como EXPIRED quando a limpeza remove o objeto e mostra o estado na galeria', async () => {
      const image = await createImage({ status: ImageStatus.DONE });

      const res = await sendWebhook(deletePayload(image.storageKey));
      expect(res.status).toBe(200);
      expect(res.body.results[0].outcome).toBe('expired');

      const again = await sendWebhook(deletePayload(image.storageKey));
      expect(again.body.results[0].outcome).toBe('already_expired');

      const gallery = await request(ctx.url)
        .get('/api/images')
        .set('Authorization', `Bearer ${token}`);
      expect(gallery.status).toBe(200);
      expect(gallery.body.items).toEqual([
        expect.objectContaining({
          _id: String(image._id),
          status: ImageStatus.EXPIRED,
          failureCode: ImageFailureCode.OBJECT_DELETED,
          failureReason: expect.any(String),
          expiredAt: expect.any(String),
          retryable: false,
        }),
      ]);

      const filtered = await request(ctx.url)
        .get('/api/images')
        .query({ status: ImageStatus.EXPIRED })
        .set('Authorization', `Bearer ${token}`);
      expect(filtered.body.total).toBe(1);
    });

    it('ignora a remoção de uma imagem que o próprio usuário está excluindo', async () => {
      const image = await createImage({
        status: ImageStatus.DONE,
        deletionRequestedAt: new Date(),
      });

      const res = await sendWebhook(deletePayload(image.storageKey));

      expect(res.body.results[0].outcome).toBe('deletion_requested');
      expect((await imageModel.findById(image._id).lean())?.status).toBe(
        ImageStatus.DONE,
      );
    });

    it('responde 400 para notificação assinada porém malformada', async () => {
      const res = await sendWebhook({ notification_type: 'upload' });
      expect(res.status).toBe(400);
    });
  });

  describe('job de expiração', () => {
    it('marca como FAILED o upload cujo objeto não apareceu e bloqueia o retry', async () => {
      const image = await createImage();
      await backdate(image._id, { createdAt: new Date(Date.now() - HOUR) });

      const summary = await job.runOnce();

      expect(summary.failed).toBeGreaterThanOrEqual(1);
      const failed = await imageModel.findById(image._id).lean();
      expect(failed).toMatchObject({
        status: ImageStatus.FAILED,
        failureCode: ImageFailureCode.UPLOAD_MISSING,
      });
      expect(failed?.failedAt).toBeInstanceOf(Date);

      const retry = await request(ctx.url)
        .post(`/api/images/${String(image._id)}/reprocess`)
        .set('Authorization', `Bearer ${token}`)
        .send({});
      expect(retry.status).toBe(409);

      await job.runOnce();
      expect((await imageModel.findById(image._id).lean())?.status).toBe(
        ImageStatus.FAILED,
      );
    });

    it('confirma, sem marcar falha, o upload que existe mas cujo webhook se perdeu', async () => {
      const image = await createImage();
      await storage.upload({
        storageKey: image.storageKey,
        content: Buffer.from('abc'),
        mimeType: 'image/jpeg',
      });
      await backdate(image._id, { createdAt: new Date(Date.now() - HOUR) });

      await job.runOnce();

      const stored = await imageModel.findById(image._id).lean();
      expect(stored?.status).toBe(ImageStatus.UPLOADED);
      expect(stored?.storageConfirmedAt).toBeInstanceOf(Date);
      await storage.delete(image.storageKey);
    });

    it('expira falhas abandonadas e remove os objetos do storage', async () => {
      const image = await createImage({
        status: ImageStatus.FAILED,
        failureCode: ImageFailureCode.PROCESSING_FAILED,
      });
      await storage.upload({
        storageKey: image.storageKey,
        content: Buffer.from('abc'),
        mimeType: 'image/jpeg',
      });
      await backdate(image._id, {
        failedAt: new Date(Date.now() - 8 * 24 * HOUR),
      });

      await job.runOnce();

      const expired = await imageModel.findById(image._id).lean();
      expect(expired).toMatchObject({
        status: ImageStatus.EXPIRED,
        failureCode: ImageFailureCode.ABANDONED,
      });
      expect(expired?.storagePurgedAt).toBeInstanceOf(Date);
      await expect(storage.exists(image.storageKey)).resolves.toBe(false);

      // O webhook de remoção gerado pela própria limpeza não muda nada.
      const res = await sendWebhook(deletePayload(image.storageKey));
      expect(res.body.results[0].outcome).toBe('already_expired');
    });

    it('não expira falhas recentes, que ainda podem ser reprocessadas', async () => {
      const image = await createImage({
        status: ImageStatus.FAILED,
        failureCode: ImageFailureCode.PROCESSING_FAILED,
        failedAt: new Date(),
      });

      await job.runOnce();

      expect((await imageModel.findById(image._id).lean())?.status).toBe(
        ImageStatus.FAILED,
      );
      const retry = await request(ctx.url)
        .post(`/api/images/${String(image._id)}/reprocess`)
        .set('Authorization', `Bearer ${token}`)
        .send({});
      expect(retry.status).toBe(200);
      expect(retry.body.status).toBe(ImageStatus.PROCESSING);
    });
  });
});
