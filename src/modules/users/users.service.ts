import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as crypto from 'crypto';
import * as bcrypt from 'bcryptjs';
import {
  User,
  UserDocument,
  UserPreferences,
  UserStatusValue,
} from './schemas/user.schema';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UserProfileResponseDto } from './dto/user-profile-response.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { PreferencesDto } from './dto/preferences.dto';
import { getCorrelationId } from '../shared/logging/correlation-context';
import { Role } from './enums/role.enum';
import { verifyPassword } from '../auth/password-verifier';
import { PASSWORD_PATTERN } from '../auth/dto/register.dto';

// US-018: quantos hashes de refresh tokens já rotacionados ficam guardados por
// usuário para detectar reuso. Com access token de 15 min isso cobre ~25 h de
// uso contínuo; reuso de um token mais antigo que isso cai no 401 comum.
export const MAX_ROTATED_REFRESH_HASHES = 100;

// Campos da cadeia de refresh removidos ao revogar/encerrar a sessão.
export const REFRESH_CHAIN_FIELDS = {
  refreshTokenHash: 1,
  refreshTokenExpiresAt: 1,
  rotatedRefreshTokenHashes: 1,
} as const;

const PROFILE_FIELDS = ['name', 'email', 'bio', 'company', 'timezone'] as const;
const PREFERENCE_FIELDS = [
  'language',
  'theme',
  'emailNotifications',
  'processingNotifications',
  'productUpdates',
] as const;

const DEFAULT_PREFERENCES: UserPreferences = {
  language: 'pt-BR',
  theme: 'system',
  emailNotifications: true,
  processingNotifications: true,
  productUpdates: false,
};

const EMAIL_TAKEN = 'E-mail já cadastrado.';
const INVALID_CREDENTIALS = 'Credenciais inválidas.';

@Injectable()
export class UsersService {
  private readonly bcryptCost: number;

  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    config: ConfigService,
  ) {
    this.bcryptCost = config.get<number>('BCRYPT_COST', 12);
  }

  // Mantém compatibilidade com hashes scrypt usados pelo endpoint de usuários.
  private async hashPassword(password: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const salt = crypto.randomBytes(16).toString('hex');
      crypto.scrypt(password, salt, 64, (err, derivedKey) => {
        if (err) return reject(err);
        resolve(`${salt}:${derivedKey.toString('hex')}`);
      });
    });
  }

  /** Cria usuário após verificar e-mail e deriva a senha antes de persistir. */
  async create(dto: CreateUserDto) {
    const email = dto.email.toLowerCase().trim();
    const exists = await this.userModel.findOne({
      email,
      deleted: { $ne: true },
    });
    if (exists) throw new ConflictException('E-mail já cadastrado.');

    const passwordHash = await this.hashPassword(dto.password);
    const saved = await this.persist({
      name: dto.name,
      email,
      passwordHash,
      status: dto.status,
      roles: [Role.USER],
    });
    return this.toResponse(saved);
  }

  // Cria o usuário com um passwordHash JÁ calculado (usado por /auth/register).
  async createWithHash(data: {
    name: string;
    email: string;
    passwordHash: string;
    roles?: string[];
  }) {
    const saved = await this.persist(data);
    return {
      id: saved._id.toString(),
      name: saved.name,
      email: saved.email,
      roles: saved.roles,
    };
  }

  /** Verifica se o e-mail pertence a uma conta não removida. */
  async existsByEmail(email: string): Promise<boolean> {
    return !!(await this.userModel.findOne({ email, deleted: { $ne: true } }));
  }

  // Visão interna para o login: inclui o hash. Nunca devolver em respostas.
  async findAuthByEmail(email: string) {
    const doc = await this.userModel
      .findOne({ email, deleted: { $ne: true }, status: 'ACTIVE' })
      .select('+passwordHash');
    if (!doc) return null;
    return {
      id: doc._id.toString(),
      name: doc.name,
      email: doc.email,
      roles: doc.roles,
      passwordHash: doc.passwordHash,
      tokenVersion: doc.tokenVersion ?? 0,
    };
  }

  // US-018: dono de um refresh token, seja o token ATUAL da cadeia ou um já
  // rotacionado. Usado para aplicar o rate limit por usuário antes de rotacionar.
  async findRefreshTokenOwner(
    tokenHash: string,
  ): Promise<{ id: string } | null> {
    const doc = await this.userModel
      .findOne({
        status: 'ACTIVE',
        $or: [
          { refreshTokenHash: tokenHash },
          { rotatedRefreshTokenHashes: tokenHash },
        ],
      })
      .select('_id')
      .lean();
    return doc ? { id: doc._id.toString() } : null;
  }

  // Rotação do refresh token em UMA operação atômica: só troca se o hash atual
  // confere e não expirou. O hash antigo vai para o histórico da cadeia
  // (rotatedRefreshTokenHashes), o que permite detectar reuso depois.
  // Devolve o usuário com os papéis ATUAIS (lidos do banco nesta mesma
  // operação), ou null se o token não é o atual/válido. Dois refresh
  // simultâneos com o mesmo token: só um vence.
  async rotateRefreshToken(
    currentHash: string,
    newHash: string,
    newExpiresAt: Date,
  ) {
    const doc = await this.userModel.findOneAndUpdate(
      {
        deleted: { $ne: true },
        status: 'ACTIVE',
        refreshTokenHash: currentHash,
        refreshTokenExpiresAt: { $gt: new Date() },
      },
      {
        $set: {
          refreshTokenHash: newHash,
          refreshTokenExpiresAt: newExpiresAt,
        },
        $push: {
          rotatedRefreshTokenHashes: {
            $each: [currentHash],
            $slice: -MAX_ROTATED_REFRESH_HASHES,
          },
        },
      },
      { new: true },
    );
    if (!doc) return null;
    return {
      id: doc._id.toString(),
      email: doc.email,
      roles: doc.roles,
      tokenVersion: doc.tokenVersion ?? 0,
    };
  }

  // US-018: reuso de um token já rotacionado. Revoga a cadeia inteira (token
  // atual + histórico) em uma operação atômica. Devolve o id do usuário
  // afetado, ou null se o hash não pertence a nenhuma cadeia ativa.
  async revokeRefreshTokenChain(rotatedHash: string): Promise<string | null> {
    const doc = await this.userModel
      .findOneAndUpdate(
        { rotatedRefreshTokenHashes: rotatedHash },
        { $unset: REFRESH_CHAIN_FIELDS },
      )
      .select('_id')
      .lean();
    return doc ? doc._id.toString() : null;
  }

  // Logout (US-016): remove o refresh token e o histórico da cadeia.
  // Idempotente: se já não houver token (ou o usuário não existir), não altera
  // nada.
  async clearRefreshToken(id: string): Promise<void> {
    await this.userModel.updateOne(
      { _id: id },
      { $unset: REFRESH_CHAIN_FIELDS },
    );
  }

  // Login: inicia uma NOVA cadeia (o histórico da anterior é descartado).
  async saveRefreshToken(
    id: string,
    refreshTokenHash: string,
    refreshTokenExpiresAt: Date,
  ): Promise<void> {
    await this.userModel.updateOne(
      { _id: id, deleted: { $ne: true } },
      {
        $set: { refreshTokenHash, refreshTokenExpiresAt },
        $unset: { rotatedRefreshTokenHashes: 1 },
      },
    );
  }

  /** Busca os dados mínimos para iniciar uma redefinição de senha. */
  async findByEmail(email: string) {
    const doc = await this.userModel.findOne({ email, deleted: { $ne: true } });
    if (!doc) return null;
    return {
      id: doc._id.toString(),
      email: doc.email,
    };
  }

  /** Persiste somente o hash do token e sua expiração. */
  async savePasswordResetToken(
    id: string,
    passwordResetTokenHash: string,
    passwordResetExpiresAt: Date,
  ): Promise<boolean> {
    const result = await this.userModel.updateOne(
      { _id: id, deleted: { $ne: true } },
      { $set: { passwordResetTokenHash, passwordResetExpiresAt } },
    );
    return result.matchedCount > 0;
  }

  /** Localiza uma conta apenas se o token de redefinição ainda não expirou. */
  async findByResetToken(tokenHash: string) {
    const doc = await this.userModel
      .findOne({
        deleted: { $ne: true },
        status: 'ACTIVE',
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { $gt: new Date() },
      })
      .select('+passwordResetTokenHash');

    if (!doc) return null;
    return {
      id: doc._id.toString(),
      email: doc.email,
    };
  }

  // Finaliza a troca, atualiza a senha, limpa o token de reset e
  // invalida os refresh tokens ativos
  async completePasswordReset(
    userId: string,
    tokenHash: string,
    newPasswordHash: string,
  ): Promise<boolean> {
    const result = await this.userModel.updateOne(
      {
        _id: userId,
        deleted: { $ne: true },
        status: 'ACTIVE',
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { $gt: new Date() },
      },
      {
        $set: {
          passwordHash: newPasswordHash,
          refreshTokenHash: null,
          refreshTokenExpiresAt: null,
        },
        $unset: {
          passwordResetTokenHash: 1,
          passwordResetExpiresAt: 1,
          rotatedRefreshTokenHashes: 1,
        },
      },
    );
    return result.modifiedCount === 1;
  }

  /** Atualiza o documento e incrementa a revisão consumida pela projeção. */
  async update(id: string, dto: UpdateUserDto) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Usuário não encontrado.');

    const user = await this.userModel.findOneAndUpdate(
      { _id: id, deleted: { $ne: true } },
      {
        $set: {
          ...dto,
          projectionPending: true,
          projectionCorrelationId: getCorrelationId(),
        },
        $inc: { revision: 1 },
      },
      { new: true, runValidators: true },
    );
    if (!user) throw new NotFoundException('Usuário não encontrado.');
    return this.toResponse(user);
  }

  /** Lê o perfil da própria conta no modelo de escrita. */
  async getProfile(id: string): Promise<UserProfileResponseDto> {
    return this.toProfile(await this.findActiveById(id));
  }

  /** Atualiza campos públicos da própria conta, com e-mail normalizado. */
  async updateProfile(
    id: string,
    dto: UpdateProfileDto,
  ): Promise<UserProfileResponseDto> {
    this.assertValidId(id);
    const fields: Record<string, string> = {};
    for (const field of PROFILE_FIELDS) {
      const value = dto[field];
      if (value === undefined) continue;
      fields[field] = field === 'email' ? value.trim().toLowerCase() : value;
    }
    if (Object.keys(fields).length === 0)
      return this.toProfile(await this.findActiveById(id));

    if (fields.email) {
      const taken = await this.userModel.findOne({
        email: fields.email,
        deleted: { $ne: true },
        _id: { $ne: id },
      });
      if (taken) throw this.emailTaken();
    }

    try {
      const updated = await this.userModel.findOneAndUpdate(
        { _id: id, deleted: { $ne: true } },
        { $set: fields },
        { new: true, runValidators: true },
      );
      if (!updated) throw new NotFoundException('Usuário não encontrado.');
      return this.toProfile(updated);
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw this.emailTaken();
      throw error;
    }
  }

  /** Troca a senha após conferir a atual e invalida todas as sessões. */
  async changePassword(id: string, dto: ChangePasswordDto): Promise<void> {
    this.assertValidId(id);
    const user = await this.findAuthById(id);
    if (
      !user ||
      !(await verifyPassword(dto.currentPassword, user.passwordHash))
    ) {
      throw this.invalidCredential('invalid_current_password');
    }
    this.assertNewPassword(dto.newPassword, dto.currentPassword);

    const passwordHash = await bcrypt.hash(dto.newPassword, this.bcryptCost);
    // CAS: só troca se senha, status e tokenVersion observados continuam os mesmos.
    const updated = await this.userModel.findOneAndUpdate(
      {
        _id: id,
        deleted: { $ne: true },
        status: 'ACTIVE',
        passwordHash: user.passwordHash,
        tokenVersion: user.tokenVersion ?? 0,
      },
      {
        $set: { passwordHash },
        $unset: {
          ...REFRESH_CHAIN_FIELDS,
          passwordResetTokenHash: 1,
          passwordResetExpiresAt: 1,
        },
        $inc: { tokenVersion: 1, revision: 1 },
      },
    );
    if (!updated) {
      throw this.invalidCredential('invalid_current_password');
    }
  }

  /** Encerra a própria conta; chamar novamente não altera nem falha. */
  async deleteAccount(id: string, dto: DeleteAccountDto): Promise<void> {
    this.assertValidId(id);
    const user = await this.userModel
      .findOne({ _id: id, status: 'ACTIVE' })
      .select('+passwordHash');
    if (user?.deleted) return;
    if (
      !user ||
      user.status !== 'ACTIVE' ||
      !dto.password ||
      !(await verifyPassword(dto.password, user.passwordHash))
    ) {
      throw this.invalidCredential('invalid_password');
    }

    await this.userModel.updateOne(
      { _id: id, deleted: { $ne: true }, status: 'ACTIVE' },
      {
        $set: {
          deleted: true,
          email: `deleted:${id}`,
          name: 'Deleted user',
          bio: '',
          company: '',
          timezone: '',
          preferences: {},
          projectionPending: true,
          projectionCorrelationId: getCorrelationId(),
        },
        $unset: {
          passwordHash: 1,
          ...REFRESH_CHAIN_FIELDS,
          passwordResetTokenHash: 1,
          passwordResetExpiresAt: 1,
        },
        $inc: { tokenVersion: 1, revision: 1 },
      },
    );
  }

  async softDeleteByAdmin(id: string): Promise<void> {
    this.assertValidId(id);
    const result = await this.userModel.updateOne(
      { _id: id, deleted: { $ne: true } },
      {
        $set: {
          deleted: true,
          status: 'INACTIVE',
          email: `deleted:${id}`,
          name: 'Deleted user',
          bio: '',
          company: '',
          timezone: '',
          preferences: {},
          projectionPending: true,
          projectionCorrelationId: getCorrelationId(),
        },
        $unset: {
          passwordHash: 1,
          ...REFRESH_CHAIN_FIELDS,
          passwordResetTokenHash: 1,
          passwordResetExpiresAt: 1,
        },
        $inc: { tokenVersion: 1, revision: 1 },
      },
    );
    if (result.matchedCount === 0)
      throw new NotFoundException('Usuário não encontrado.');
  }

  /** Lê as preferências da própria conta no modelo de escrita. */
  async getPreferences(id: string): Promise<UserPreferences> {
    return this.toPreferences(await this.findActiveById(id));
  }

  /** Atualiza somente as preferências informadas. */
  async updatePreferences(
    id: string,
    dto: PreferencesDto,
  ): Promise<UserPreferences> {
    this.assertValidId(id);
    const set: Record<string, unknown> = {};
    for (const field of PREFERENCE_FIELDS) {
      const value = dto[field];
      if (value !== undefined) set[`preferences.${field}`] = value;
    }
    if (Object.keys(set).length === 0) return this.getPreferences(id);

    const updated = await this.userModel.findOneAndUpdate(
      { _id: id, deleted: { $ne: true } },
      { $set: set },
      { new: true, runValidators: true },
    );
    if (!updated) throw new NotFoundException('Usuário não encontrado.');
    return this.toPreferences(updated);
  }

  /** Faz remoção lógica e apaga credenciais que não devem permanecer no documento. */
  async remove(id: string) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Usuário não encontrado.');
    const result = await this.userModel.updateOne(
      { _id: id, deleted: { $ne: true } },
      {
        $set: {
          deleted: true,
          email: `deleted:${id}`,
          name: 'Deleted user',
          bio: '',
          company: '',
          timezone: '',
          preferences: {},
          projectionPending: true,
          projectionCorrelationId: getCorrelationId(),
        },
        $inc: { revision: 1 },
        $unset: {
          passwordHash: 1,
          ...REFRESH_CHAIN_FIELDS,
          passwordResetTokenHash: 1,
          passwordResetExpiresAt: 1,
        },
      },
    );
    if (result.matchedCount === 0)
      throw new NotFoundException('Usuário não encontrado.');
  }

  private assertValidId(id: string): void {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Usuário não encontrado.');
  }

  private async findActiveById(id: string): Promise<UserDocument> {
    this.assertValidId(id);
    const user = await this.userModel.findOne({
      _id: id,
      deleted: { $ne: true },
    });
    if (!user) throw new NotFoundException('Usuário não encontrado.');
    return user;
  }

  private async findAuthById(id: string) {
    return this.userModel
      .findOne({ _id: id, deleted: { $ne: true }, status: 'ACTIVE' })
      .select('+passwordHash');
  }

  private emailTaken(): ConflictException {
    return new ConflictException({ message: EMAIL_TAKEN, code: 'email_taken' });
  }

  private invalidCredential(code: string): HttpException {
    return new HttpException(
      { message: INVALID_CREDENTIALS, code },
      HttpStatus.UNAUTHORIZED,
    );
  }

  private assertNewPassword(
    newPassword: string,
    currentPassword: string,
  ): void {
    if (newPassword === currentPassword) {
      throw this.invalidNewPassword(
        'newPassword deve ser diferente da senha atual',
      );
    }
    if (
      typeof newPassword !== 'string' ||
      newPassword.length < 8 ||
      !PASSWORD_PATTERN.test(newPassword)
    ) {
      throw this.invalidNewPassword(
        'newPassword deve ter no mínimo 8 caracteres, com ao menos uma letra e um dígito',
      );
    }
  }

  private invalidNewPassword(reason: string): HttpException {
    return new HttpException(
      {
        message: 'Validation failed',
        errors: [{ field: 'newPassword', reason }],
      },
      HttpStatus.BAD_REQUEST,
    );
  }

  private toProfile(doc: UserDocument): UserProfileResponseDto {
    const obj = doc.toObject();
    return {
      id: obj._id.toString(),
      name: obj.name,
      email: obj.email,
      role: String(obj.roles?.[0] ?? Role.USER).toLowerCase() as
        'user' | 'admin',
      bio: obj.bio ?? '',
      company: obj.company ?? '',
      timezone: obj.timezone ?? 'America/Sao_Paulo',
      createdAt: new Date(obj.createdAt).toISOString(),
    };
  }

  private toPreferences(doc: UserDocument): UserPreferences {
    const preferences = doc.toObject().preferences ?? {};
    return {
      language: preferences.language ?? DEFAULT_PREFERENCES.language,
      theme: preferences.theme ?? DEFAULT_PREFERENCES.theme,
      emailNotifications:
        preferences.emailNotifications ??
        DEFAULT_PREFERENCES.emailNotifications,
      processingNotifications:
        preferences.processingNotifications ??
        DEFAULT_PREFERENCES.processingNotifications,
      productUpdates:
        preferences.productUpdates ?? DEFAULT_PREFERENCES.productUpdates,
    };
  }

  private persist(data: {
    name: string;
    email: string;
    passwordHash: string;
    status?: string;
    roles?: string[];
  }) {
    return new this.userModel({
      ...data,
      revision: 1,
      projectionPending: true,
      projectionCorrelationId: getCorrelationId(),
    }).save();
  }

  private toResponse(doc: UserDocument) {
    const obj = doc.toObject();
    return {
      id: obj._id.toString(),
      name: obj.name,
      email: obj.email,
      status: obj.status,
      createdAt: obj['createdAt'],
      updatedAt: obj['updatedAt'],
    };
  }

  /** Lê a versão atual para a estratégia JWT rejeitar tokens desatualizados. */
  async getTokenVersion(id: string): Promise<number | null> {
    if (!Types.ObjectId.isValid(id)) return null;
    const user = await this.userModel
      .findById(id)
      .select('tokenVersion deleted status')
      .lean();
    return user && !user.deleted && user.status === 'ACTIVE'
      ? (user.tokenVersion ?? 0)
      : null;
  }

  /** Atualiza papéis e versão para que JWTs anteriores deixem de ser aceitos. */
  async updateRoles(id: string, roles: Role[]) {
    return this.updateAdminFields(id, { role: roles[0] });
  }

  async setStatus(id: string, status: UserStatusValue) {
    return this.updateAdminFields(id, { status });
  }

  async updateAdminFields(
    id: string,
    dto: { role?: Role; status?: UserStatusValue },
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Usuário não encontrado.');
    }
    if (dto.role === undefined && dto.status === undefined) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    const set: Record<string, unknown> = {
      projectionPending: true,
      projectionCorrelationId: getCorrelationId(),
    };
    if (dto.role !== undefined) set.roles = [dto.role];
    if (dto.status !== undefined) set.status = dto.status;

    const unset: Record<string, 1> = {};
    if (dto.role !== undefined || dto.status !== undefined) {
      Object.assign(unset, REFRESH_CHAIN_FIELDS, {
        passwordResetTokenHash: 1,
        passwordResetExpiresAt: 1,
      });
    }

    const updated = await this.userModel.findOneAndUpdate(
      { _id: id, deleted: { $ne: true } },
      {
        $set: set,
        $unset: unset,
        $inc: { tokenVersion: 1, revision: 1 },
      },
      { new: true, runValidators: true },
    );

    if (!updated) {
      throw new NotFoundException('Usuário não encontrado.');
    }
    return this.toResponse(updated);
  }
}
