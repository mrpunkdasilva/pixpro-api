import { ApiProperty } from '@nestjs/swagger';

export class AuditEntryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  actor!: string;

  @ApiProperty()
  action!: string;

  @ApiProperty()
  target!: string;

  @ApiProperty()
  targetType!: string;

  @ApiProperty({ description: 'Metadados já redacionados' })
  metadata!: Record<string, unknown>;

  @ApiProperty()
  details!: string;

  @ApiProperty({ format: 'date-time' })
  occurredAt!: string;
}

export class AuditPageDto {
  @ApiProperty({ type: [AuditEntryDto] })
  items!: AuditEntryDto[];

  @ApiProperty()
  totalItems!: number;

  @ApiProperty()
  totalPages!: number;

  @ApiProperty()
  currentPage!: number;
}
