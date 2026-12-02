import { Logger } from '@nestjs/common';
import { EventPublisher } from '../events/event-publisher';
import { InMemoryEventPublisher } from '../events/in-memory-event-publisher';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';

// Item 3: evento user.registered, com MongoDB e Redis REAIS e o adaptador em
// memória. Este arquivo escuta em 127.0.0.23.
const IP = '127.0.0.23';
const EMAIL_FILTER = { email: /@events\.test$/ };
const PASSWORD = 'Senha1234';

describe('POST /api/auth/register: evento user.registered (integração)', () => {
  let ctx: AuthIntegrationApp;
  let publisher: InMemoryEventPublisher;

  const register = (email: string) =>
    ctx.post('/api/auth/register', {
      name: 'Ana Silva',
      email,
      password: PASSWORD,
    });

  beforeAll(async () => {
    ctx = await createAuthIntegrationApp(IP);
    publisher = ctx.app.get<InMemoryEventPublisher>(EventPublisher, {
      strict: false,
    });
  });

  beforeEach(async () => {
    await ctx.userModel.deleteMany(EMAIL_FILTER);
    await ctx.redis.del(`rl:register:ip:${IP}`);
    publisher.clear();
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await ctx.userModel.deleteMany(EMAIL_FILTER);
    await ctx.redis.del(`rl:register:ip:${IP}`);
    await ctx.app.close();
  });

  it('publica UM evento no tópico users com { type, userId, email }, sem senha, hash nem tokens', async () => {
    const res = await register('ana@events.test');

    expect(res.status).toBe(201);
    expect(publisher.published).toEqual([
      {
        topic: 'users',
        payload: {
          type: 'user.registered',
          userId: res.body.id,
          email: 'ana@events.test',
        },
      },
    ]);
    expect(JSON.stringify(publisher.published)).not.toMatch(
      new RegExp(`${PASSWORD}|password|hash|token|\\$2[aby]\\$`, 'i'),
    );
  });

  it('só publica DEPOIS de salvar: o usuário já existe no banco quando o evento sai', async () => {
    let existedAtPublish: number | undefined;
    const publish = jest
      .spyOn(publisher, 'publish')
      .mockImplementation(async () => {
        existedAtPublish = await ctx.userModel.countDocuments({
          email: 'ana@events.test',
        });
      });

    const res = await register('ana@events.test');

    expect(res.status).toBe(201);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(existedAtPublish).toBe(1);
  });

  it('se o publish falhar, o cadastro segue com 201, o usuário é salvo e há um warn', async () => {
    jest.spyOn(publisher, 'publish').mockRejectedValue(new Error('fila fora'));
    const warn = jest.spyOn(Logger.prototype, 'warn');

    const res = await register('ana@events.test');

    expect(res.status).toBe(201);
    expect(
      await ctx.userModel.countDocuments({ email: 'ana@events.test' }),
    ).toBe(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Falha ao publicar user.registered'),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(PASSWORD);
  });
});
