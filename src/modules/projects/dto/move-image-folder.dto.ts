import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsMongoId, IsOptional } from 'class-validator';

export class MoveImageFolderDto {
  @ApiPropertyOptional({
    description:
      'ID da pasta de destino. Use null ou omita o campo para mover para a raiz do projeto.',
    nullable: true,
    example: '665f1e3a9c7c4a0012a4b321',
    type: String,
  })
  @IsOptional()
  @IsMongoId()
  folderId?: string | null;
}
