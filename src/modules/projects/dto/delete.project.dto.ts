import { ApiHideProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class DeleteProjectDto {
  @ApiPropertyOptional({
    description:
      'Nome exato do projeto. Obrigatório quando o projeto ainda possui imagens.',
    example: 'Meu Projeto',
    maxLength: 120,
  })
  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(120)
  confirmation?: string;

  @ApiHideProperty()
  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(120)
  name?: string;
}
