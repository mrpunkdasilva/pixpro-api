import { ArgumentMetadata, BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsEmail,
  IsInt,
  IsString,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { createValidationPipe, FieldError } from './validation-pipe.factory';

class AddressDto {
  @IsString()
  street!: string;
}

class TestDto {
  @IsString()
  @MinLength(3)
  name!: string;

  @IsEmail()
  email!: string;

  @Type(() => Number)
  @IsInt()
  @Min(18)
  age!: number;

  @ValidateNested()
  @Type(() => AddressDto)
  address!: AddressDto;
}

class NoTypeDto {
  @IsInt()
  count!: number;
}

const bodyMeta = (
  metatype: ArgumentMetadata['metatype'],
): ArgumentMetadata => ({
  type: 'body',
  metatype,
  data: '',
});

const validPayload = {
  name: 'Gustavo',
  email: 'g@example.com',
  age: '30',
  address: { street: 'Rua A' },
};

async function catchBadRequest(
  value: unknown,
  meta: ArgumentMetadata,
): Promise<BadRequestException> {
  const pipe = createValidationPipe();
  try {
    await pipe.transform(value, meta);
  } catch (error) {
    return error as BadRequestException;
  }
  throw new Error('expected the pipe to throw');
}

const fieldsOf = (error: BadRequestException): string[] =>
  ((error.getResponse() as { message: FieldError[] }).message ?? [])
    .map((m) => m.field)
    .sort();

describe('createValidationPipe', () => {
  it('transforms a valid payload into the DTO class with declared types', async () => {
    const pipe = createValidationPipe();

    const result = await pipe.transform(validPayload, bodyMeta(TestDto));

    expect(result).toBeInstanceOf(TestDto);
    expect(result.age).toBe(30); // string -> number via @Type
    expect(result.address).toBeInstanceOf(AddressDto);
  });

  it('transforms query values (strings) into numbers', async () => {
    const pipe = createValidationPipe();

    const result = await pipe.transform(validPayload, {
      type: 'query',
      metatype: TestDto,
      data: '',
    });

    expect(typeof result.age).toBe('number');
  });

  it('returns 400 with statusCode, error and message', async () => {
    const error = await catchBadRequest({}, bodyMeta(TestDto));

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toMatchObject({
      statusCode: 400,
      error: 'Bad Request',
      message: expect.any(Array),
    });
  });

  it('returns one entry per invalid field, each with a messages array', async () => {
    const error = await catchBadRequest(
      { name: 'Gu', email: 'nope', age: 10, address: { street: 'Rua A' } },
      bodyMeta(TestDto),
    );

    const { message } = error.getResponse() as { message: FieldError[] };

    expect(fieldsOf(error)).toEqual(['age', 'email', 'name']);
    message.forEach((entry) => {
      expect(typeof entry.field).toBe('string');
      expect(entry.messages.length).toBeGreaterThan(0);
    });
  });

  it('rejects unknown properties (forbidNonWhitelisted)', async () => {
    const error = await catchBadRequest(
      { ...validPayload, extra: true },
      bodyMeta(TestDto),
    );

    expect(fieldsOf(error)).toEqual(['extra']);
    const { message } = error.getResponse() as { message: FieldError[] };
    expect(message[0].messages[0]).toContain('should not exist');
  });

  it('reports nested errors using dot notation', async () => {
    const error = await catchBadRequest(
      { ...validPayload, address: { street: 123 } },
      bodyMeta(TestDto),
    );

    expect(fieldsOf(error)).toEqual(['address.street']);
  });

  it('does not convert types implicitly (needs explicit @Type)', async () => {
    const error = await catchBadRequest({ count: '5' }, bodyMeta(NoTypeDto));

    expect(fieldsOf(error)).toEqual(['count']);
  });
});
