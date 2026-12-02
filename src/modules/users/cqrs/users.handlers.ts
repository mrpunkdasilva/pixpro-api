import { Injectable } from '@nestjs/common';
import { UsersService } from '../users.service';
import { CreateUserDto } from '../dto/create-user.dto';
import { UpdateUserDto } from '../dto/update-user.dto';
import { QueryUserDto } from '../dto/query-user.dto';
import { UsersReadService } from './users-read.service';

@Injectable()
export class CreateUserHandler {
  constructor(private readonly users: UsersService) {}
  /** Encaminha o comando de criação ao repositório de escrita. */
  execute(dto: CreateUserDto) {
    return this.users.create(dto);
  }
}

@Injectable()
export class UpdateUserHandler {
  constructor(private readonly users: UsersService) {}
  /** Encaminha a atualização ao modelo de escrita. */
  execute(id: string, dto: UpdateUserDto) {
    return this.users.update(id, dto);
  }
}

@Injectable()
export class DeleteUserHandler {
  constructor(private readonly users: UsersService) {}
  /** Encaminha a remoção lógica ao modelo de escrita. */
  execute(id: string) {
    return this.users.remove(id);
  }
}

@Injectable()
export class ListUsersHandler {
  constructor(private readonly users: UsersReadService) {}
  /** Executa a consulta de lista na projeção de leitura. */
  execute(query: QueryUserDto) {
    return this.users.findAll(query);
  }
}

@Injectable()
export class GetUserHandler {
  constructor(private readonly users: UsersReadService) {}
  /** Executa a consulta individual na projeção de leitura. */
  execute(id: string) {
    return this.users.findOne(id);
  }
}
