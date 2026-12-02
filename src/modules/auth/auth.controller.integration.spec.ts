// BCRYPT_COST precisa ser definido ANTES de importar o app (o ConfigModule lê
// o ambiente na importação). Nos testes o custo é 4; em produção, 12.
process.env.BCRYPT_COST = '4';

import { getModelToken } from '@nestjs/mongoose';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import type Redis from 'ioredis';
import { Model } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { configureApp } from '../../app.setup';
import { User, UserDocument } from '../users/schemas/user.schema';
import { REDIS_CLIENT } from './rate-limit/redis.module';

// US-014 A2: integração do registro com o app completo (filtro e pipe reais)
// e MongoDB REAL (sem mocks). Os e-mails deste arquivo usam o domínio
// @register.test, e só eles são apagados, para não interferir em outros
// testes que usem o mesmo banco.
const EMAIL_FILTER = { email: /@register\.test$/ };
const PASSWORD = 'Senha1234';

describe('POST /api/auth/register (integração, MongoDB real)', () => {
  let app: NestExpressApplication;
  let userModel: Model<UserDocument>;
  let redis: Redis;

  // O limite de cadastro é por IP (5/hora) e estes testes enviam do mesmo IP:
  // o contador é zerado a cada teste (só a chave do IP local deste arquivo).
  const clearRegisterLimiter = async () => {
    const keys = await redis.keys('rl:register:ip:*127.0.0.1');
    if (keys.length) await redis.del(...keys);
  };

  const register = (body: object) =>
    request(app.getHttpServer()).post('/api/auth/register').send(body);
  const valid = {
    name: 'Ana Silva',
    email: 'ana@register.test',
    password: PASSWORD,
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();

    userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
    redis = app.get<Redis>(REDIS_CLIENT, { strict: false });
    await userModel.init(); // garante o índice único antes dos testes
  });

  beforeEach(async () => {
    await userModel.deleteMany(EMAIL_FILTER);
    await clearRegisterLimiter();
  });

  afterAll(async () => {
    await userModel.deleteMany(EMAIL_FILTER);
    await clearRegisterLimiter();
    await app.close();
  });

  it('responde 201 com id, name, email e roles, sem senha nem hash (rota pública)', async () => {
    const res = await register(valid);

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{24}$/),
      name: 'Ana Silva',
      email: 'ana@register.test',
      roles: ['USER'],
    });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toMatch(/password|hash|\$2[aby]\$/i);
  });

  it('rejeita tentativa de definir ADMIN no cadastro público', async () => {
    const res = await register({
      ...valid,
      email: 'role-escalation@register.test',
      roles: ['ADMIN'],
    });

    expect(res.status).toBe(400);
    expect(await userModel.countDocuments(EMAIL_FILTER)).toBe(0);
  });

  it('a senha armazenada é diferente da enviada e é um hash bcrypt válido', async () => {
    await register(valid);

    const stored = await userModel
      .findOne({ email: 'ana@register.test' })
      .select('+passwordHash');
    expect(stored?.passwordHash).toBeDefined();
    expect(stored?.passwordHash).not.toBe(PASSWORD);
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$04\$/);
    expect(await bcrypt.compare(PASSWORD, stored?.passwordHash as string)).toBe(
      true,
    );
    expect(stored?.roles).toEqual(['USER']);
  });

  it('normaliza o e-mail (trim e minúsculas) antes de salvar', async () => {
    const res = await register({ ...valid, email: '  ANA@Register.TEST ' });

    expect(res.status).toBe(201);
    expect(res.body.email).toBe('ana@register.test');
    expect(await userModel.countDocuments({ email: 'ana@register.test' })).toBe(
      1,
    );
  });

  it('responde 409 para e-mail duplicado, mesmo com outra caixa de letras', async () => {
    await register(valid);

    const res = await register({ ...valid, email: 'ANA@register.test' });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe('E-mail já cadastrado.');
    expect(await userModel.countDocuments(EMAIL_FILTER)).toBe(1);
  });

  it('responde 400 com os erros por campo NA RESPOSTA HTTP', async () => {
    const res = await register({
      name: '',
      email: 'nao-e-email',
      password: 'curta',
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Validation failed');
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'name', reason: 'name é obrigatório' },
        { field: 'email', reason: 'email deve ser um e-mail válido' },
        {
          field: 'password',
          reason: 'password deve ter no mínimo 8 caracteres',
        },
        {
          field: 'password',
          reason: 'password deve conter ao menos uma letra e um dígito',
        },
      ]),
    );
    expect(await userModel.countDocuments(EMAIL_FILTER)).toBe(0);
  });

  it.each([
    ['sem letra', '12345678'],
    ['sem dígito', 'somenteletras'],
    ['com 7 caracteres', 'Senha12'],
  ])(
    'rejeita senha %s com 400 apenas no campo password',
    async (_name, password) => {
      const res = await register({ ...valid, password });

      expect(res.status).toBe(400);
      expect(
        (res.body.errors as { field: string }[]).map((e) => e.field),
      ).toEqual(expect.arrayContaining(['password']));
      expect(
        (res.body.errors as { field: string }[]).every(
          (e) => e.field === 'password',
        ),
      ).toBe(true);
    },
  );

  it('aceita senha com exatamente 8 caracteres, letra e dígito', async () => {
    const res = await register({ ...valid, password: 'Senha123' });

    expect(res.status).toBe(201);
  });
});
