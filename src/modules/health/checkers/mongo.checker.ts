import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { DependencyChecker } from '../health.types';

const CONNECTED = 1;

@Injectable()
export class MongoChecker implements DependencyChecker {
  readonly name = 'mongodb';

  constructor(@InjectConnection() private readonly connection: Connection) {}

  // Verifica o estado da conexão Mongoose e confirma acesso ao servidor com ping.
  async check(): Promise<void> {
    if (this.connection.readyState !== CONNECTED || !this.connection.db) {
      throw new Error('mongodb not connected');
    }
    await this.connection.db.admin().ping();
  }
}
