import {
  ValidationArguments,
  ValidationOptions,
  registerDecorator,
} from 'class-validator';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function toTime(value: unknown, endOfDay = false): number | null {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return null;
  if (endOfDay && typeof value === 'string' && DATE_ONLY.test(value)) {
    return time + ONE_DAY_MS - 1;
  }
  return time;
}

/**
 * Garante que a data da propriedade não é anterior à de `field`. Valores
 * ausentes ou inválidos são ignorados: o formato é papel de outro validador.
 */
export function IsNotBefore(
  field: string,
  options?: ValidationOptions,
  compareOptions: { endOfDay?: boolean } = {},
): PropertyDecorator {
  return (target: object, propertyKey: string | symbol): void => {
    registerDecorator({
      name: 'isNotBefore',
      target: target.constructor,
      propertyName: String(propertyKey),
      constraints: [field, compareOptions.endOfDay ?? false],
      options,
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          const [otherField, endOfDay] = args.constraints as [string, boolean];
          const start = toTime(
            (args.object as Record<string, unknown>)[otherField],
          );
          const end = toTime(value, endOfDay);
          return start === null || end === null || end >= start;
        },
        defaultMessage(args: ValidationArguments): string {
          const [otherField] = args.constraints as [string];
          return `${args.property} não pode ser anterior a ${otherField}`;
        },
      },
    });
  };
}
