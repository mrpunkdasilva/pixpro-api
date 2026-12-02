import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Matches, MinLength } from 'class-validator';
import { PASSWORD_PATTERN } from './register.dto';

export class ResetPasswordDto {
  @ApiProperty({ description: 'Token opaco recebido no link de recuperação' })
  @IsString({ message: 'token deve ser um texto' })
  @IsNotEmpty({ message: 'token é obrigatório' })
  token!: string;

  @ApiProperty({
    example: 'NovaSenha1234',
    minLength: 8,
    description: 'Mínimo de 8 caracteres, com ao menos uma letra e um dígito',
  })
  @IsString({ message: 'newPassword deve ser um texto' })
  @MinLength(8, { message: 'newPassword deve ter no mínimo 8 caracteres' })
  @Matches(PASSWORD_PATTERN, {
    message: 'newPassword deve conter ao menos uma letra e um dígito',
  })
  newPassword!: string;
}
