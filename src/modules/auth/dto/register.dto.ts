import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

// Pelo menos uma letra (qualquer idioma) e um dígito.
export const PASSWORD_PATTERN = /^(?=.*\p{L})(?=.*\d).+$/u;

export class RegisterDto {
  @ApiProperty({ example: 'Ana Silva', maxLength: 150 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'name deve ser um texto' })
  @IsNotEmpty({ message: 'name é obrigatório' })
  @MaxLength(150, { message: 'name deve ter no máximo 150 caracteres' })
  name!: string;

  @ApiProperty({ example: 'ana.silva@exemplo.com', maxLength: 255 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'email deve ser um e-mail válido' })
  @MaxLength(255, { message: 'email deve ter no máximo 255 caracteres' })
  email!: string;

  @ApiProperty({
    example: 'Senha1234',
    minLength: 8,
    description: 'Mínimo de 8 caracteres, com ao menos uma letra e um dígito',
  })
  @IsString({ message: 'password deve ser um texto' })
  @MinLength(8, { message: 'password deve ter no mínimo 8 caracteres' })
  @Matches(PASSWORD_PATTERN, {
    message: 'password deve conter ao menos uma letra e um dígito',
  })
  password!: string;
}

export class UserProfileDto {
  @ApiProperty({ example: '6700f3c2a1b2c3d4e5f60718' })
  id!: string;

  @ApiProperty({ example: 'Ana Silva' })
  name!: string;

  @ApiProperty({ example: 'ana.silva@exemplo.com' })
  email!: string;

  @ApiProperty({ example: ['USER'], isArray: true, type: String })
  roles!: string[];
}
