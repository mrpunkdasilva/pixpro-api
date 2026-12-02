import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import * as bcrypt from 'bcryptjs';
import { Model, mongo } from 'mongoose';
import { Role } from '../users/enums/role.enum';
import { User, UserDocument } from '../users/schemas/user.schema';
import { UsersService } from '../users/users.service';

@Injectable()
export class AdminSeedService implements OnApplicationBootstrap {
  constructor(
    private readonly config: ConfigService,
    private readonly users: UsersService,
    @InjectModel(User.name) private readonly model: Model<UserDocument>,
  ) {}

  // Hook do NestJS executado na inicialização; cria o admin uma única vez.
  async onApplicationBootstrap(): Promise<void> {
    const email = this.config.get<string>('ADMIN_EMAIL');
    const password = this.config.get<string>('ADMIN_PASSWORD');
    if (!email || !password) return;

    // Garante o índice único usado para arbitrar inicializações simultâneas.
    await this.model.createIndexes();
    if (await this.adminExists(email)) return;

    const passwordHash = await bcrypt.hash(
      password,
      this.config.get<number>('BCRYPT_COST', 12),
    );
    try {
      await this.users.createWithHash({
        name: 'Administrador',
        email,
        passwordHash,
        roles: [Role.ADMIN],
      });
    } catch (error) {
      if (
        !(error instanceof mongo.MongoServerError && error.code === 11000) ||
        !(await this.adminExists(email))
      ) {
        throw error;
      }
    }
  }

  private async adminExists(email: string): Promise<boolean> {
    const user = await this.users.findAuthByEmail(email);
    if (!user) return false;
    if (user.roles.includes(Role.ADMIN)) return true;
    throw new Error('ADMIN_EMAIL já pertence a uma conta sem o papel ADMIN.');
  }
}
