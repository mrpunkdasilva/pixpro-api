import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class RefreshTokenDto {
  @ApiProperty({ description: 'Refresh token recebido no login ou no refresh' })
  @IsString({ message: 'refreshToken deve ser um texto' })
  @IsNotEmpty({ message: 'refreshToken é obrigatório' })
  @MaxLength(256, { message: 'refreshToken deve ter no máximo 256 caracteres' })
  refreshToken!: string;
}

export class TokenPairDto {
  @ApiProperty({ description: 'JWT de acesso HS256' })
  accessToken!: string;

  @ApiProperty({ description: 'Refresh token opaco de uso único' })
  refreshToken!: string;
}

export class RefreshResponseDto {
  @ApiProperty({
    description:
      'Novo JWT HS256 de 15 minutos (sub, email, roles). Os papéis são lidos do banco no momento do refresh, então uma mudança de papel vale já no próximo refresh.',
  })
  accessToken!: string;

  @ApiProperty({
    description:
      'Novo refresh token opaco de 7 dias. Substitui o enviado, que deixa de valer imediatamente. Guarde sempre o último recebido.',
    example: 'Q2xhdWRlLWV4YW1wbGUtcmVmcmVzaC10b2tlbi0zMmJ5dGVz',
  })
  refreshToken!: string;
}
