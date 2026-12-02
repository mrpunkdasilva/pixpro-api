import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { DependencyChecker } from '../health.types';
import { USERS_READ_CONNECTION } from '../../users/cqrs/user-projection.schema';

@Injectable()
export class UsersReadChecker implements DependencyChecker {
  readonly name = 'mongodbRead';
  constructor(
    // Injeta a conexão nomeada da projeção de leitura, separada do Mongo principal.
    @InjectConnection(USERS_READ_CONNECTION)
    private readonly connection: Connection,
  ) {}

  // Confirma que a conexão de leitura está ativa e responde a ping administrativo.
  async check(): Promise<void> {
    if (this.connection.readyState !== 1 || !this.connection.db)
      throw new Error('read database not connected');
    await this.connection.db.admin().ping();
  }
}
