import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuthIntegrationApp,
  createAuthIntegrationApp,
} from '../../../test/support/auth-integration-app';

describe('Recuperação de senha para o Web', () => {
  const ip = '127.0.0.26';
  const email = `${randomUUID()}@password-reset.test`;
  const password = 'Senha1234';
  const newPassword = 'NovaSenha5678';
  let ctx: AuthIntegrationApp;
  let inbox: string;

  beforeAll(async () => {
    inbox = await mkdtemp(join(tmpdir(), 'pixpro-reset-'));
    ctx = await createAuthIntegrationApp(ip);
    await ctx.redis.del(`rl:register:ip:${ip}`);
  }, 30_000);

  afterAll(async () => {
    try {
      if (ctx) {
        await ctx.userModel.deleteOne({ email });
        await ctx.redis.del(`rl:register:ip:${ip}`);
      }
    } finally {
      await ctx?.app.close();
      if (inbox) {
        for (const file of await readdir(inbox))
          await unlink(join(inbox, file));
        await rmdir(inbox);
      }
    }
  });

  it('entrega o link local, consome o token uma vez e invalida a sessão antiga', async () => {
    await ctx
      .post('/api/auth/register', { name: 'Usuário', email, password })
      .expect(201);
    const login = await ctx
      .post('/api/auth/login', { email, password })
      .expect(200);

    const config = ctx.app.get(ConfigService);
    config.set('NODE_ENV', 'development');
    config.set('LOCAL_PASSWORD_RESET_INBOX', inbox);
    config.set('CORS_ORIGIN', 'http://localhost:4200');
    try {
      await ctx
        .post('/api/auth/forgot-password', { email: `unknown-${email}` })
        .expect(202)
        .expect('');
      expect(await readdir(inbox)).toEqual([]);

      await ctx
        .post('/api/auth/forgot-password', { email })
        .expect(202)
        .expect('');
      const files = await readdir(inbox);
      expect(files).toHaveLength(1);
      const message = await readFile(join(inbox, files[0]), 'utf8');
      const link = new URL(message.trim().split('\n').at(-1)!);
      expect(link.origin).toBe('http://localhost:4200');
      expect(link.pathname).toBe('/reset-password');
      const token = link.searchParams.get('token');
      expect(token).toEqual(expect.any(String));

      const reset = () =>
        ctx.post('/api/auth/reset-password', { token, newPassword });
      const results = await Promise.all([reset(), reset()]);
      expect(results.map(({ status }) => status).sort()).toEqual([204, 400]);

      await ctx
        .post('/api/auth/refresh', { refreshToken: login.body.refreshToken })
        .expect(401);
      await ctx.post('/api/auth/login', { email, password }).expect(401);
      await ctx
        .post('/api/auth/login', { email, password: newPassword })
        .expect(200);
    } finally {
      config.set('NODE_ENV', 'test');
    }
  }, 15_000);
});
