// BCRYPT_COST precisa ser definido ANTES de importar o app (o ConfigModule lê
// o ambiente na importação). Nos testes o custo é 4; em produção, 12.
process.env.BCRYPT_COST = '4';

import { Agent } from 'node:http';
import { getModelToken } from '@nestjs/mongoose';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type Redis from 'ioredis';
import type { Model } from 'mongoose';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { REDIS_CLIENT } from '../../src/modules/auth/rate-limit/redis.module';
import {
  User,
  UserDocument,
} from '../../src/modules/users/schemas/user.schema';

export interface AuthIntegrationApp {
  app: NestExpressApplication;
  // URL do servidor, já no endereço de loopback escolhido.
  url: string;
  // POST com o IP de ORIGEM fixado em loopbackIp (é esse IP que a API vê).
  post: (path: string, body?: object) => request.Test;
  userModel: Model<UserDocument>;
  redis: Redis;
}

// Sobe o app COMPLETO (filtro, pipe e módulos reais) com MongoDB e Redis reais,
// escutando em `loopbackIp` (ex.: 127.0.0.21). Como o limite de cadastro é por
// IP e o cliente de teste também usa esse endereço, cada arquivo de teste tem
// o SEU contador (rl:register:ip:<loopbackIp>) e eles não interferem entre si
// quando o Jest roda arquivos em paralelo.
export async function createAuthIntegrationApp(
  loopbackIp: string,
): Promise<AuthIntegrationApp> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  await app.listen(0, loopbackIp);

  const userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
  await userModel.init(); // garante o índice único antes dos testes

  // No Windows o cliente sai por 127.0.0.1 mesmo conectando em 127.0.0.21;
  // por isso o IP de origem é fixado no agent HTTP.
  const agent = new Agent({ localAddress: loopbackIp });
  const url = await app.getUrl();

  return {
    app,
    url,
    post: (path, body) => request(url).post(path).agent(agent).send(body),
    userModel,
    redis: app.get<Redis>(REDIS_CLIENT, { strict: false }),
  };
}
