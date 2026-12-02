import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import { JobStatus } from '../enums/job-status.enum';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

export class QueryJobsDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  page?: number = 1;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number = 10;

  @ApiPropertyOptional({
    enum: JobStatus,
    description: 'Filtra jobs pelo status atual',
  })
  @IsEnum(JobStatus)
  @IsOptional()
  status?: JobStatus;

  @ApiPropertyOptional({
    description: 'Filtra jobs por ObjectId da imagem',
    example: '68a1f2c4d3e4b5a6f7c8d9e1',
  })
  @Matches(OBJECT_ID_PATTERN, {
    message: 'imageId deve ser um ObjectId válido',
  })
  @IsOptional()
  imageId?: string;
}
