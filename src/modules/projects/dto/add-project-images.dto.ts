import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsMongoId,
} from 'class-validator';

export const MAX_PROJECT_IMAGES_PER_REQUEST = 200;

export class AddProjectImagesDto {
  @ApiProperty({
    description: 'IDs das imagens que serão adicionadas ao projeto.',
    example: ['665f1c2b8f1b2c0012345678', '665f1c2b8f1b2c0012345679'],
    type: [String],
    minItems: 1,
    maxItems: MAX_PROJECT_IMAGES_PER_REQUEST,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PROJECT_IMAGES_PER_REQUEST)
  @ArrayUnique()
  @IsMongoId({ each: true })
  imageIds!: string[];
}
