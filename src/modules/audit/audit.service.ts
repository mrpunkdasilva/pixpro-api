import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import { getCorrelationId } from '../shared/logging/correlation-context';
import { QueryAuditDto } from './dto/query-audit.dto';
import { redactAuditMetadata } from './audit-redaction';
import { AuditLog, AuditLogDocument } from './audit.schema';

export interface AuditRecordInput {
  actorId: string;
  actorEmail: string;
  action: string;
  targetId: string;
  targetEmail?: string;
  targetDisplay?: string;
  targetType?: string;
  metadata: Record<string, unknown>;
}

export interface AdminAuditEntry {
  id: string;
  actor: string;
  action: string;
  target: string;
  targetType: string;
  metadata: Record<string, unknown>;
  details: string;
  occurredAt: string;
  createdAt: string;
}

export interface AdminAuditPage {
  items: AdminAuditEntry[];
  totalItems: number;
  totalPages: number;
  currentPage: number;
}

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const contains = (value: string) => new RegExp(escapeRegex(value.trim()), 'i');

interface AuditRow {
  _id: { toString(): string };
  actorId?: string;
  actorEmail?: string;
  action: string;
  targetId: string;
  targetEmail?: string;
  targetDisplay?: string;
  targetType?: string;
  metadata?: Record<string, unknown>;
  occurredAt?: Date | string;
  createdAt?: Date | string;
}

@Injectable()
export class AuditService {
  constructor(
    @InjectModel(AuditLog.name)
    private readonly auditModel: Model<AuditLogDocument>,
  ) {}

  /** Gravação única: os metadados são redacionados antes de tocar no banco. */
  async record(input: AuditRecordInput): Promise<void> {
    const safeMetadata = redactAuditMetadata(input.metadata ?? {}) as Record<
      string,
      unknown
    >;
    await new this.auditModel({
      ...input,
      metadata: safeMetadata,
      occurredAt: new Date(),
      correlationId: getCorrelationId(),
    }).save();
  }

  async search(query: QueryAuditDto): Promise<AdminAuditPage> {
    const conditions: FilterQuery<AuditLogDocument>[] = [];
    if (query.actor) {
      const pattern = contains(query.actor);
      conditions.push({ $or: [{ actorId: pattern }, { actorEmail: pattern }] });
    }
    if (query.action) conditions.push({ action: contains(query.action) });
    if (query.target) {
      const pattern = contains(query.target);
      conditions.push({
        $or: [
          { targetId: pattern },
          { targetEmail: pattern },
          { targetDisplay: pattern },
        ],
      });
    }
    if (query.from || query.to) {
      const range: Record<string, Date> = {};
      if (query.from) range.$gte = new Date(query.from);
      if (query.to) range.$lte = new Date(query.to);
      conditions.push({ createdAt: range });
    }

    const filter: FilterQuery<AuditLogDocument> =
      conditions.length > 0 ? { $and: conditions } : {};
    const [rows, totalItems] = await Promise.all([
      this.auditModel
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean()
        .exec(),
      this.auditModel.countDocuments(filter),
    ]);

    return {
      items: rows.map((row) => this.toEntry(row)),
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / query.limit)),
      currentPage: query.page,
    };
  }

  /** Usado pelo histórico por alvo da US-087; mantém o contrato anterior. */
  async listByTarget(
    targetId: string,
    page: number,
    limit: number,
  ): Promise<AdminAuditPage> {
    return this.search({
      target: targetId,
      page,
      limit,
      actor: undefined,
      action: undefined,
      from: undefined,
      to: undefined,
    });
  }

  private toEntry(row: AuditRow): AdminAuditEntry {
    const metadata = redactAuditMetadata(row.metadata ?? {}) as Record<
      string,
      unknown
    >;
    const occurredAt = this.toIso(row.occurredAt ?? row.createdAt);
    return {
      id: row._id.toString(),
      actor: row.actorEmail || row.actorId || '',
      action: row.action || '',
      target: row.targetEmail || row.targetDisplay || row.targetId || '',
      targetType: row.targetType || 'resource',
      metadata,
      details: this.formatDetails(metadata),
      occurredAt,
      createdAt: this.toIso(row.createdAt),
    };
  }

  private formatDetails(metadata: Record<string, unknown>): string {
    const entries = Object.entries(metadata ?? {});
    if (entries.length === 0) return '—';
    return entries
      .map(([key, value]) => {
        const text =
          value instanceof Date
            ? value.toISOString()
            : typeof value === 'object'
              ? JSON.stringify(value)
              : String(value);
        return `${key}=${text}`;
      })
      .join('; ');
  }

  private toIso(value: Date | string | undefined): string {
    if (!value) return new Date(0).toISOString();
    return value instanceof Date
      ? value.toISOString()
      : new Date(value).toISOString();
  }
}
