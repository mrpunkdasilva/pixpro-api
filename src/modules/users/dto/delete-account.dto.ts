import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { PASSWORD_MAX_LENGTH } from '../schemas/user.schema';

// Senha ausente também resulta em 401 genérico no serviço, sem revelar o motivo.
export class DeleteAccountDto {
  @ApiPropertyOptional({ format: 'password', maxLength: PASSWORD_MAX_LENGTH })
  @IsOptional()
  @IsString({ message: 'password deve ser um texto' })
  @MaxLength(PASSWORD_MAX_LENGTH, {
    message: `password deve ter no máximo ${PASSWORD_MAX_LENGTH} caracteres`,
  })
  password?: string;
}
