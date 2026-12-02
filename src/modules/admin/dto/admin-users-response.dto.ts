import { ApiProperty } from '@nestjs/swagger';
import { Role } from '../../users/enums/role.enum';
import { USER_STATUSES } from '../../users/schemas/user.schema';

export class AdminUserResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty({ type: [String], enum: Role })
  roles!: Role[];

  @ApiProperty({ enum: USER_STATUSES })
  status!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class AdminUsersPageDto {
  @ApiProperty({ type: [AdminUserResponseDto] })
  items!: AdminUserResponseDto[];

  @ApiProperty()
  totalItems!: number;

  @ApiProperty()
  totalPages!: number;

  @ApiProperty()
  currentPage!: number;
}

export class AdminUserAuditEntryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  actor!: string;

  @ApiProperty()
  action!: string;

  @ApiProperty()
  target!: string;

  @ApiProperty()
  details!: string;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class AdminUserAuditPageDto {
  @ApiProperty({ type: [AdminUserAuditEntryDto] })
  items!: AdminUserAuditEntryDto[];

  @ApiProperty()
  totalItems!: number;

  @ApiProperty()
  totalPages!: number;

  @ApiProperty()
  currentPage!: number;
}
