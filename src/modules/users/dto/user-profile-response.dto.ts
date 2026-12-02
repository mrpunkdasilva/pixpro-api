import { ApiProperty } from '@nestjs/swagger';

export class UserProfileResponseDto {
  @ApiProperty({ example: '60d5ec49f1d2c81128d4e5f60718' })
  id!: string;

  @ApiProperty({ example: 'Ana Silva' })
  name!: string;

  @ApiProperty({ example: 'ana.silva@exemplo.com' })
  email!: string;

  @ApiProperty({ enum: ['user', 'admin'] })
  role!: 'user' | 'admin';

  @ApiProperty({ default: '' })
  bio!: string;

  @ApiProperty({ default: '' })
  company!: string;

  @ApiProperty({ default: 'America/Sao_Paulo' })
  timezone!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}
