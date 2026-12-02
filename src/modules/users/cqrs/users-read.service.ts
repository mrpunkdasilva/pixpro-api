import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, SortOrder, Types } from 'mongoose';
import { QueryUserDto } from '../dto/query-user.dto';
import {
  UserProjection,
  USERS_READ_CONNECTION,
} from './user-projection.schema';
import { UserQueryCache } from './user-query-cache';

@Injectable()
export class UsersReadService {
  constructor(
    @InjectModel(UserProjection.name, USERS_READ_CONNECTION)
    private readonly model: Model<UserProjection>,
    private readonly cache: UserQueryCache,
  ) {}

  /** Busca e pagina a projeção; o cache evita repetir consultas equivalentes. */
  findAll(query: QueryUserDto) {
    const {
      page = 1,
      limit = 10,
      sortBy = 'createdAt',
      order = 'desc',
      search,
      status,
    } = query;
    return this.cache.remember(
      { page, limit, sortBy, order, search, status },
      async () => {
        const filter: FilterQuery<UserProjection> = { deleted: false };
        if (search) {
          const regex = new RegExp(
            search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
            'i',
          );
          filter.$or = [{ name: regex }, { email: regex }];
        }
        if (status) filter.status = status;
        const sort: Record<string, SortOrder> = {
          [sortBy === 'id' ? '_id' : sortBy]: order === 'asc' ? 1 : -1,
        };
        if (sortBy !== 'id') sort._id = 1;
        const [totalItems, docs] = await Promise.all([
          this.model.countDocuments(filter),
          this.model
            .find(filter)
            .select('name email status createdAt updatedAt')
            .sort(sort)
            .skip((page - 1) * limit)
            .limit(limit)
            .lean()
            .exec(),
        ]);
        return {
          items: docs.map((doc) => this.response(doc)),
          totalItems,
          totalPages: Math.ceil(totalItems / limit),
          currentPage: page,
        };
      },
    );
  }

  /** Lê um registro da projeção e converte ausência/ID inválido em 404. */
  async findOne(id: string) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Usuário não encontrado.');
    return this.cache.remember({ id }, async () => {
      const doc = await this.model
        .findOne({ _id: id, deleted: false })
        .select('name email status createdAt updatedAt')
        .lean()
        .exec();
      if (!doc) throw new NotFoundException('Usuário não encontrado.');
      return this.response(doc);
    });
  }

  private response(doc: UserProjection & { _id: Types.ObjectId }) {
    return {
      id: doc._id.toString(),
      name: doc.name,
      email: doc.email,
      status: doc.status,
      createdAt: doc.createdAt?.toISOString(),
      updatedAt: doc.updatedAt?.toISOString(),
    };
  }
}
