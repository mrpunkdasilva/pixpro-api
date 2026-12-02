import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import { Model } from 'mongoose';
import {
  USERS_TOPIC,
  USER_PASSWORD_RESET_REQUESTED,
} from '../auth/auth.service';
import type { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  AdminAuditEntry,
  AdminAuditPage,
  AuditService,
} from '../audit/audit.service';
import { EventPublisher } from '../events/event-publisher';
import { LocalPasswordResetInbox } from '../notifications/local-password-reset-inbox.service';
import { Role } from '../users/enums/role.enum';
import {
  User,
  UserDocument,
  UserStatusValue,
} from '../users/schemas/user.schema';
import { UsersService } from '../users/users.service';
import { ADMIN_USER_ACTIONS } from './admin-user-actions';
import { UpdateAdminUserDto } from './dto/admin-user-commands.dto';
import {
  AdminUserAuditPageDto,
  AdminUserResponseDto,
  AdminUsersPageDto,
} from './dto/admin-users-response.dto';
import { QueryAdminUsersDto } from './dto/query-admin-users.dto';

const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

interface UserRow {
  _id: { toString(): string };
  name: string;
  email: string;
  roles: Role[];
  status: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  deleted?: boolean;
}

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

@Injectable()
export class AdminUsersService {
  private readonly logger = new Logger(AdminUsersService.name);

  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly events: EventPublisher,
    private readonly inbox: LocalPasswordResetInbox,
  ) {}

  async list(query: QueryAdminUsersDto): Promise<AdminUsersPageDto> {
    const filter: Record<string, unknown> = { deleted: false };
    if (query.search) {
      filter['search'] = new RegExp(escapeRegExp(query.search), 'i');
    }
    if (query.role) filter['roles'] = query.role;
    if (query.status) filter['status'] = query.status;

    const [rows, totalItems] = await Promise.all([
      this.userModel
        .find(filter)
        .select('name email roles status createdAt updatedAt')
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean()
        .exec(),
      this.userModel.countDocuments(filter),
    ]);

    return {
      items: (rows as unknown as UserRow[]).map((row) => this.toDto(row)),
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / query.limit)),
      currentPage: query.page,
    };
  }

  async update(
    id: string,
    dto: UpdateAdminUserDto,
    actor: AuthUser,
  ): Promise<AdminUserResponseDto> {
    if (dto.role === undefined && dto.status === undefined) {
      throw new BadRequestException('Validation failed');
    }

    const user = await this.findUser(id);
    this.assertSelfUpdateAllowed(user, dto, actor);

    const targetId = user._id.toString();
    const updated = (await this.users.updateAdminFields(targetId, {
      role: dto.role,
      status: dto.status,
    })) as AdminUserResponseDto;

    if (dto.role !== undefined) {
      await this.audit.record({
        actorId: actor.id,
        actorEmail: actor.email,
        action: ADMIN_USER_ACTIONS.roleChanged,
        targetId,
        targetEmail: user.email,
        metadata: { from: this.primaryRole(user), to: dto.role },
      });
    }

    if (dto.status !== undefined) {
      await this.audit.record({
        actorId: actor.id,
        actorEmail: actor.email,
        action:
          dto.status === 'INACTIVE'
            ? ADMIN_USER_ACTIONS.deactivated
            : ADMIN_USER_ACTIONS.reactivated,
        targetId,
        targetEmail: user.email,
        metadata: { from: user.status, to: dto.status },
      });
    }

    return updated;
  }

  async changeRole(
    id: string,
    role: Role,
    actor: AuthUser,
  ): Promise<AdminUserResponseDto> {
    return this.update(id, { role }, actor);
  }

  async setStatus(
    id: string,
    status: UserStatusValue,
    actor: AuthUser,
  ): Promise<AdminUserResponseDto> {
    return this.update(id, { status }, actor);
  }

  async deleteUser(id: string, actor: AuthUser): Promise<void> {
    const user = await this.findUser(id);
    if (user._id.toString().toLowerCase() === actor.id.toLowerCase())
      throw this.selfActionConflict(user);

    const targetId = user._id.toString();
    await this.users.softDeleteByAdmin(targetId);

    await this.audit.record({
      actorId: actor.id,
      actorEmail: actor.email,
      action: ADMIN_USER_ACTIONS.deleted,
      targetId,
      targetEmail: user.email,
      metadata: { deleted: true },
    });
  }

  async requestPasswordReset(id: string, actor: AuthUser): Promise<void> {
    const user = await this.findUser(id);
    const targetId = user._id.toString();
    const rawToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);

    const saved = await this.users.savePasswordResetToken(
      targetId,
      sha256(rawToken),
      expiresAt,
    );
    if (!saved) throw new NotFoundException('Usuário não encontrado.');

    try {
      await this.events.publish(USERS_TOPIC, {
        type: USER_PASSWORD_RESET_REQUESTED,
        userId: targetId,
        email: user.email,
        token: rawToken,
        requestedBy: actor.id,
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Falha ao publicar ${USER_PASSWORD_RESET_REQUESTED}: userId=${targetId}, motivo=${(error as Error).message}`,
      );
    }

    await this.inbox.deliver(user.email, rawToken);

    await this.audit.record({
      actorId: actor.id,
      actorEmail: actor.email,
      action: ADMIN_USER_ACTIONS.passwordResetRequested,
      targetId,
      targetEmail: user.email,
      metadata: { requestedBy: actor.email },
    });
  }

  async listAudit(
    id: string,
    page: number,
    limit: number,
  ): Promise<AdminUserAuditPageDto> {
    await this.findUser(id);
    const result: AdminAuditPage = await this.audit.listByTarget(
      id,
      page,
      limit,
    );
    return {
      items: result.items.map((entry: AdminAuditEntry) => ({ ...entry })),
      totalItems: result.totalItems,
      totalPages: result.totalPages,
      currentPage: result.currentPage,
    };
  }

  private assertSelfUpdateAllowed(
    user: UserRow,
    dto: UpdateAdminUserDto,
    actor: AuthUser,
  ): void {
    if (actor.id.toLowerCase() !== user._id.toString().toLowerCase()) return;
    if (dto.status !== 'INACTIVE' && dto.role !== Role.USER) return;
    throw this.selfActionConflict(user);
  }

  private selfActionConflict(user: UserRow): ConflictException {
    return new ConflictException({
      message: 'admin_user_self_action_forbidden',
      code: 'admin_user_self_action_forbidden',
      status: user.status,
      currentStatus: user.status,
    });
  }

  private async findUser(id: string): Promise<UserRow> {
    const user = await this.userModel
      .findById(id)
      .select('name email roles status createdAt updatedAt deleted')
      .lean();
    if (!user || user.deleted)
      throw new NotFoundException('Usuário não encontrado.');
    return user as unknown as UserRow;
  }

  private primaryRole(user: UserRow): Role {
    return user.roles.includes(Role.ADMIN) ? Role.ADMIN : Role.USER;
  }

  private toDto(row: UserRow): AdminUserResponseDto {
    return {
      id: row._id.toString(),
      name: row.name,
      email: row.email,
      roles: row.roles ?? [Role.USER],
      status: row.status,
      createdAt: this.toIso(row.createdAt),
      updatedAt: this.toIso(row.updatedAt),
    };
  }

  private toIso(value: Date | string): string {
    return value instanceof Date
      ? value.toISOString()
      : new Date(value).toISOString();
  }
}
