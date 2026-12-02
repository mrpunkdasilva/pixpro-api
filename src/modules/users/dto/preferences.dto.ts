import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsEnum, ValidateIf } from 'class-validator';
import {
  PREFERENCE_LANGUAGES,
  PREFERENCE_THEMES,
  type PreferenceLanguage,
  type PreferenceTheme,
} from '../schemas/user.schema';

// A conversão implícita do ValidationPipe transforma "true" em true; restaurar
// o valor original antes de validar garante que somente booleanos sejam aceitos.
export function IsStrictBoolean(field: string) {
  return (target: object, propertyName: string) => {
    Transform(({ value, obj }) =>
      obj && typeof obj === 'object' && field in obj
        ? (obj as Record<string, unknown>)[field]
        : value,
    )(target, propertyName);
    IsBoolean({ message: `${field} deve ser um booleano` })(
      target,
      propertyName,
    );
  };
}

export class PreferencesDto {
  @ApiPropertyOptional({ enum: PREFERENCE_LANGUAGES, default: 'pt-BR' })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsEnum(PREFERENCE_LANGUAGES, {
    message: 'language deve ser pt-BR ou en',
  })
  language?: PreferenceLanguage;

  @ApiPropertyOptional({ enum: PREFERENCE_THEMES, default: 'system' })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsEnum(PREFERENCE_THEMES, {
    message: 'theme deve ser system, light ou dark',
  })
  theme?: PreferenceTheme;

  @ApiPropertyOptional({ default: true })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsStrictBoolean('emailNotifications')
  emailNotifications?: boolean;

  @ApiPropertyOptional({ default: true })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsStrictBoolean('processingNotifications')
  processingNotifications?: boolean;

  @ApiPropertyOptional({ default: false })
  @ValidateIf((_obj, value) => value !== undefined)
  @IsStrictBoolean('productUpdates')
  productUpdates?: boolean;
}
