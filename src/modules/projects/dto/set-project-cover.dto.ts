import { ApiProperty } from '@nestjs/swagger';
import { IsMongoId, ValidateIf } from 'class-validator';

export class SetProjectCoverDto {
  @ApiProperty({
    description:
      'ID da imagem do projeto que será usada como capa. Use null para remover a capa.',
    example: '665f1c2b8f1b2c0012345678',
    nullable: true,
    type: String,
  })
  @ValidateIf((_dto, value) => value !== null)
  @IsMongoId()
  imageId!: string | null;
}
