import { ApiProperty } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PASSWORD_PATTERN } from '../../auth/dto/register.dto';
import { PASSWORD_MAX_LENGTH } from '../schemas/user.schema';

export class ChangePasswordDto {
  @ApiProperty({ format: 'password', maxLength: PASSWORD_MAX_LENGTH })
  @IsString({ message: 'currentPassword deve ser um texto' })
  @IsNotEmpty({ message: 'currentPassword é obrigatório' })
  @MaxLength(PASSWORD_MAX_LENGTH, {
    message: `currentPassword deve ter no máximo ${PASSWORD_MAX_LENGTH} caracteres`,
  })
  currentPassword!: string;

  @ApiProperty({
    format: 'password',
    minLength: 8,
    maxLength: PASSWORD_MAX_LENGTH,
    description: 'Mínimo de 8 caracteres, com ao menos uma letra e um dígito',
  })
  @IsString({ message: 'newPassword deve ser um texto' })
  @MinLength(8, { message: 'newPassword deve ter no mínimo 8 caracteres' })
  @MaxLength(PASSWORD_MAX_LENGTH, {
    message: `newPassword deve ter no máximo ${PASSWORD_MAX_LENGTH} caracteres`,
  })
  @Matches(PASSWORD_PATTERN, {
    message: 'newPassword deve conter ao menos uma letra e um dígito',
  })
  newPassword!: string;
}
