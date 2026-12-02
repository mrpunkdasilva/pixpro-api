import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ImageAiStatus } from '../enums/image-ai-status.enum';
import { ImageStatus } from '../enums/image.status.enum';
import {
  IMAGE_EFFECT_FILTERS,
  IMAGE_SORT_FIELDS,
  SORT_ORDERS,
} from './query.image.dto';

export class ImageListItemDto {
  @ApiProperty()
  _id!: string;

  @ApiProperty()
  originalName!: string;

  @ApiProperty()
  url!: string;

  @ApiPropertyOptional()
  processedUrl?: string;

  @ApiProperty({ enum: ImageStatus })
  status!: ImageStatus;

  @ApiPropertyOptional({ enum: ImageAiStatus })
  aiStatus?: ImageAiStatus;

  @ApiPropertyOptional({ enum: IMAGE_EFFECT_FILTERS })
  effect?: string;

  @ApiPropertyOptional()
  projectId?: string;

  @ApiProperty()
  sizeBytes!: number;

  @ApiProperty()
  createdAt!: string;
}

export class AppliedImageFiltersDto {
  @ApiPropertyOptional({ enum: ImageStatus })
  status?: ImageStatus;

  @ApiPropertyOptional({ enum: ImageAiStatus })
  aiStatus?: ImageAiStatus;

  @ApiPropertyOptional({ enum: IMAGE_EFFECT_FILTERS })
  effect?: string;

  @ApiPropertyOptional()
  uploadedFrom?: string;

  @ApiPropertyOptional()
  uploadedTo?: string;

  @ApiPropertyOptional()
  projectId?: string;

  @ApiPropertyOptional()
  search?: string;
}

export class AppliedImageSortDto {
  @ApiProperty({ enum: [...IMAGE_SORT_FIELDS, 'position'] })
  by!: string;

  @ApiProperty({ enum: SORT_ORDERS })
  order!: string;
}

export class ImageListResponseDto {
  @ApiProperty({ type: [ImageListItemDto] })
  items!: ImageListItemDto[];

  @ApiProperty()
  page!: number;

  @ApiProperty()
  limit!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty({ type: AppliedImageFiltersDto })
  filters!: AppliedImageFiltersDto;

  @ApiProperty({ type: AppliedImageSortDto })
  sort!: AppliedImageSortDto;
}
