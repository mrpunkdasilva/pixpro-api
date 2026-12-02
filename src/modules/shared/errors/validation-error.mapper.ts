import type { ValidationError } from 'class-validator';
import { BadRequestException } from '@nestjs/common';
import type { FieldError } from './interfaces/error-response.interface';

function flattenValidationErrors(
  validationErrors: ValidationError[],
  parentPath = '',
): FieldError[] {
  return validationErrors.flatMap((error) => {
    const field = parentPath
      ? `${parentPath}.${error.property}`
      : error.property;

    const currentErrors = Object.values(error.constraints ?? {}).map(
      (reason) => ({
        field,
        reason,
      }),
    );

    return [
      ...currentErrors,
      ...flattenValidationErrors(error.children ?? [], field),
    ];
  });
}

/** Converte erros aninhados do class-validator em uma exceção HTTP 400 por campo. */
export function createValidationException(
  validationErrors: ValidationError[],
): BadRequestException {
  return new BadRequestException({
    message: 'Validation failed',
    errors: flattenValidationErrors(validationErrors),
  });
}
