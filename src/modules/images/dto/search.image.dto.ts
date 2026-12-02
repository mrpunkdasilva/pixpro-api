import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString } from 'class-validator';
import { QueryImageDto } from './query.image.dto';

export class SearchImageDto extends QueryImageDto {
  @ApiProperty({ description: 'Prefixo do nome do arquivo' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'q é obrigatório' })
  q!: string;
}
