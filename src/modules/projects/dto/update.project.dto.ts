import { ApiHideProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidationArguments,
  ValidationOptions,
  registerDecorator,
} from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

function AtLeastOneOf(
  fields: string[],
  options?: ValidationOptions,
): PropertyDecorator {
  return (target: object, propertyKey: string | symbol): void => {
    registerDecorator({
      name: 'atLeastOneOf',
      target: target.constructor,
      propertyName: String(propertyKey),
      constraints: [fields],
      options,
      validator: {
        validate(_value: unknown, args: ValidationArguments): boolean {
          const value = args.object as Record<string, unknown>;
          return fields.some((field) => value[field] !== undefined);
        },
        defaultMessage(args: ValidationArguments): string {
          const names = args.constraints[0] as string[];
          return `Informe ao menos um dos campos: ${names.join(', ')}.`;
        },
      },
    });
  };
}

export class UpdateProjectDto {
  @ApiHideProperty()
  @AtLeastOneOf(['name', 'description'])
  private readonly _atLeastOne?: never;

  @ApiPropertyOptional({
    example: 'Projeto Atualizado',
    minLength: 1,
    maxLength: 120,
  })
  @Transform(trim)
  @IsString()
  @IsOptional()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'Nova descrição', maxLength: 500 })
  @Transform(trim)
  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;
}
