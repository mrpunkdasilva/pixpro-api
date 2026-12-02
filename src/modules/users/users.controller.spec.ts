import { Test, TestingModule } from '@nestjs/testing';
import { AUDIT_ACTION_KEY } from '../audit/audit-actions';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { UsersReadService } from './cqrs/users-read.service';
import {
  CreateUserHandler,
  UpdateUserHandler,
  DeleteUserHandler,
  ListUsersHandler,
  GetUserHandler,
} from './cqrs/users.handlers';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { QueryUserDto } from './dto/query-user.dto';

describe('UsersController', () => {
  let controller: UsersController;
  let service: typeof mockUsersService;

  const mockUserResponse = {
    id: '60d5ec49f1d2c81128d4e5f6',
    name: 'Ana Silva',
    email: 'ana.silva@exemplo.com',
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockPaginatedResponse = {
    items: [mockUserResponse],
    totalItems: 1,
    totalPages: 1,
    currentPage: 1,
  };

  const mockUsersService = {
    create: jest.fn().mockResolvedValue(mockUserResponse),
    findAll: jest.fn().mockResolvedValue(mockPaginatedResponse),
    findOne: jest.fn().mockResolvedValue(mockUserResponse),
    update: jest.fn().mockResolvedValue(mockUserResponse),
    remove: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        CreateUserHandler,
        UpdateUserHandler,
        DeleteUserHandler,
        ListUsersHandler,
        GetUserHandler,
        { provide: UsersReadService, useValue: mockUsersService },
        {
          provide: UsersService,
          useValue: mockUsersService,
        },
      ],
    }).compile();

    controller = module.get<UsersController>(UsersController);
    service = module.get(UsersService);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('create', () => {
    it('deve chamar o service.create com os dados corretos', async () => {
      const dto: CreateUserDto = {
        name: 'Ana Silva',
        email: 'ana.silva@exemplo.com',
        password: 'password123',
        status: 'ACTIVE',
      };

      const result = await controller.create(dto);

      expect(service.create).toHaveBeenCalledWith(dto);
      expect(result).toBe(mockUserResponse);

      const options = Reflect.getMetadata(AUDIT_ACTION_KEY, controller.create);
      expect(options.action).toBe('user.created');
      expect(options.targetId({ result })).toBe(mockUserResponse.id);
      expect(options.targetEmail({ result })).toBe(mockUserResponse.email);
      expect(options.metadata).toBeUndefined();
    });
  });

  describe('findAll', () => {
    it('deve chamar o service.findAll com query de parâmetros', async () => {
      const query: QueryUserDto = {
        page: 1,
        limit: 10,
        sortBy: 'createdAt',
        order: 'desc',
      };

      const result = await controller.findAll(query);

      expect(service.findAll).toHaveBeenCalledWith(query);
      expect(result).toBe(mockPaginatedResponse);
    });
  });

  describe('findOne', () => {
    it('deve chamar o service.findOne com o id correspondente', async () => {
      const id = '60d5ec49f1d2c81128d4e5f6';

      const result = await controller.findOne(id);

      expect(service.findOne).toHaveBeenCalledWith(id);
      expect(result).toBe(mockUserResponse);
    });
  });

  describe('update', () => {
    it('deve chamar o service.update com o id e o dto de atualização', async () => {
      const id = '60d5ec49f1d2c81128d4e5f6';
      const dto: UpdateUserDto = { name: 'Nome Atualizado' };

      const result = await controller.update(id, dto);

      expect(service.update).toHaveBeenCalledWith(id, dto);
      expect(result).toBe(mockUserResponse);

      const options = Reflect.getMetadata(AUDIT_ACTION_KEY, controller.update);
      expect(options.action).toBe('user.updated');
      expect(
        options.targetId({ request: { params: { id: 'target-1' } } }),
      ).toBe('target-1');
      expect(options.targetEmail({ result })).toBe(mockUserResponse.email);
    });
  });

  describe('remove', () => {
    it('deve chamar o service.remove com o id', async () => {
      const id = '60d5ec49f1d2c81128d4e5f6';

      await controller.remove(id);

      expect(service.remove).toHaveBeenCalledWith(id);
    });
  });
});
