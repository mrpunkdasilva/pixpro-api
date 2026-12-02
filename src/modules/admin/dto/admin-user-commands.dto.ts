import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDefined, IsIn, IsNotEmpty, ValidateIf } from 'class-validator';
import { Role } from '../../users/enums/role.enum';
import {
  USER_STATUSES,
  UserStatusValue,
} from '../../users/schemas/user.schema';

export class AdminUserRoleDto {
  @ApiProperty({ enum: Role })
  @IsNotEmpty()
  @IsIn(Object.values(Role))
  role!: Role;
}

export class AdminUserStatusDto {
  @ApiProperty({ enum: USER_STATUSES })
  @IsNotEmpty()
  @IsIn(USER_STATUSES)
  status!: UserStatusValue;
}

export class UpdateAdminUserDto {
  @ApiPropertyOptional({ enum: Role })
  @ValidateIf(
    (dto: UpdateAdminUserDto, value: unknown) =>
      value !== undefined || dto.status === undefined,
  )
  @IsDefined({ message: 'role ou status deve ser informado' })
  @IsIn(Object.values(Role))
  role?: Role;

  @ApiPropertyOptional({ enum: USER_STATUSES })
  @ValidateIf(
    (dto: UpdateAdminUserDto, value: unknown) =>
      value !== undefined || dto.role === undefined,
  )
  @IsDefined({ message: 'role ou status deve ser informado' })
  @IsIn(USER_STATUSES)
  status?: UserStatusValue;
}
