import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString } from 'class-validator';
import { UserProfileDto } from './register.dto';
import { TokenPairDto } from './refresh.dto';

export class LoginDto {
  @ApiProperty({ example: 'ana.silva@exemplo.com' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail({}, { message: 'email deve ser um e-mail válido' })
  email!: string;

  @ApiProperty({ example: 'Senha1234' })
  @IsString({ message: 'password deve ser um texto' })
  @IsNotEmpty({ message: 'password é obrigatório' })
  password!: string;
}

export class LoginResponseDto extends TokenPairDto {
  @ApiProperty({ type: UserProfileDto })
  user!: UserProfileDto;
}
