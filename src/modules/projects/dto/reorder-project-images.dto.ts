import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsMongoId,
} from 'class-validator';

export const MAX_PROJECT_IMAGE_ORDER = 200;

export class ReorderProjectImagesDto {
  @ApiProperty({
    description: 'IDs de todas as imagens do projeto na ordem desejada.',
    example: ['665f1c2b8f1b2c0012345678', '665f1c2b8f1b2c0012345679'],
    type: [String],
    minItems: 1,
    maxItems: MAX_PROJECT_IMAGE_ORDER,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PROJECT_IMAGE_ORDER)
  @ArrayUnique()
  @IsMongoId({ each: true })
  imageIds!: string[];
}
