import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, MaxLength, ValidateIf } from 'class-validator';
import {
  BIO_MAX_LENGTH,
  COMPANY_MAX_LENGTH,
  TIMEZONE_MAX_LENGTH,
} from '../schemas/user.schema';

export class UpdateProfileDto {
  @ApiPropertyOptional({ maxLength: 150 })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsString({ message: 'name deve ser um texto' })
  @MaxLength(150, { message: 'name deve ter no máximo 150 caracteres' })
  name?: string;

  @ApiPropertyOptional({ format: 'email', maxLength: 255 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @ValidateIf((_obj, value) => value !== undefined)
  @IsEmail({}, { message: 'email deve ser um e-mail válido' })
  @MaxLength(255, { message: 'email deve ter no máximo 255 caracteres' })
  email?: string;

  @ApiPropertyOptional({ default: '', maxLength: BIO_MAX_LENGTH })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsString({ message: 'bio deve ser um texto' })
  @MaxLength(BIO_MAX_LENGTH, {
    message: `bio deve ter no máximo ${BIO_MAX_LENGTH} caracteres`,
  })
  bio?: string;

  @ApiPropertyOptional({ default: '', maxLength: COMPANY_MAX_LENGTH })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsString({ message: 'company deve ser um texto' })
  @MaxLength(COMPANY_MAX_LENGTH, {
    message: `company deve ter no máximo ${COMPANY_MAX_LENGTH} caracteres`,
  })
  company?: string;

  @ApiPropertyOptional({
    default: 'America/Sao_Paulo',
    maxLength: TIMEZONE_MAX_LENGTH,
  })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsString({ message: 'timezone deve ser um texto' })
  @MaxLength(TIMEZONE_MAX_LENGTH, {
    message: `timezone deve ter no máximo ${TIMEZONE_MAX_LENGTH} caracteres`,
  })
  timezone?: string;
}
