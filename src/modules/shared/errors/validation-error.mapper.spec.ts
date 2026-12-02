import { BadRequestException } from '@nestjs/common';
import type { ValidationError } from 'class-validator';
import type { FieldError } from './interfaces/error-response.interface';
import { createValidationException } from './validation-error.mapper';

function makeError(partial: Partial<ValidationError>): ValidationError {
  return { property: '', ...partial } as ValidationError;
}

function getErrors(exception: BadRequestException): FieldError[] {
  return (exception.getResponse() as { errors: FieldError[] }).errors;
}

describe('createValidationException', () => {
  it('should return a BadRequestException', () => {
    const exception = createValidationException([]);

    expect(exception).toBeInstanceOf(BadRequestException);
    expect(exception.getStatus()).toBe(400);
  });

  it('should return an empty errors array when there are no validation errors', () => {
    const exception = createValidationException([]);

    expect(exception.getResponse()).toEqual(
      expect.objectContaining({
        message: 'Validation failed',
        errors: [],
      }),
    );
  });

  it('should map a single constraint to a field error', () => {
    const exception = createValidationException([
      makeError({
        property: 'email',
        constraints: { isEmail: 'email must be an email' },
      }),
    ]);

    expect(exception.getResponse()).toEqual(
      expect.objectContaining({
        message: 'Validation failed',
        errors: [{ field: 'email', reason: 'email must be an email' }],
      }),
    );
  });

  it('should create one field error per constraint of the same property', () => {
    const exception = createValidationException([
      makeError({
        property: 'password',
        constraints: {
          minLength: 'password must be longer than 8 characters',
          matches: 'password is too weak',
        },
      }),
    ]);

    const errors = getErrors(exception);
    expect(errors).toHaveLength(2);
    expect(errors).toEqual(
      expect.arrayContaining([
        {
          field: 'password',
          reason: 'password must be longer than 8 characters',
        },
        { field: 'password', reason: 'password is too weak' },
      ]),
    );
  });

  it('should map multiple properties', () => {
    const exception = createValidationException([
      makeError({
        property: 'name',
        constraints: { isNotEmpty: 'name should not be empty' },
      }),
      makeError({
        property: 'age',
        constraints: { isInt: 'age must be an integer' },
      }),
    ]);

    expect(getErrors(exception)).toEqual([
      { field: 'name', reason: 'name should not be empty' },
      { field: 'age', reason: 'age must be an integer' },
    ]);
  });

  it('should ignore properties without constraints and without children', () => {
    const exception = createValidationException([
      makeError({ property: 'noConstraints' }),
    ]);

    expect(getErrors(exception)).toEqual([]);
  });

  it('should flatten nested errors using dot notation', () => {
    const exception = createValidationException([
      makeError({
        property: 'address',
        children: [
          makeError({
            property: 'street',
            constraints: { isNotEmpty: 'street should not be empty' },
          }),
          makeError({
            property: 'geo',
            children: [
              makeError({
                property: 'lat',
                constraints: { isLatitude: 'lat must be a latitude' },
              }),
            ],
          }),
        ],
      }),
    ]);

    expect(getErrors(exception)).toEqual([
      { field: 'address.street', reason: 'street should not be empty' },
      { field: 'address.geo.lat', reason: 'lat must be a latitude' },
    ]);
  });

  it('should include both parent constraints and children errors', () => {
    const exception = createValidationException([
      makeError({
        property: 'user',
        constraints: { isObject: 'user must be an object' },
        children: [
          makeError({
            property: 'name',
            constraints: { isString: 'name must be a string' },
          }),
        ],
      }),
    ]);

    expect(getErrors(exception)).toEqual([
      { field: 'user', reason: 'user must be an object' },
      { field: 'user.name', reason: 'name must be a string' },
    ]);
  });

  it('should handle array indexes in nested properties', () => {
    const exception = createValidationException([
      makeError({
        property: 'items',
        children: [
          makeError({
            property: '0',
            children: [
              makeError({
                property: 'quantity',
                constraints: { min: 'quantity must not be less than 1' },
              }),
            ],
          }),
        ],
      }),
    ]);

    expect(getErrors(exception)).toEqual([
      { field: 'items.0.quantity', reason: 'quantity must not be less than 1' },
    ]);
  });
});
