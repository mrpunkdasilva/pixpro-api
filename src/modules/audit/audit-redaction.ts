const REDACTED = '[REDACTED]';
const TRUNCATED = '[TRUNCATED]';

const SENSITIVE_KEYS = new Set([
  'authorization',
  'apikey',
  'cookie',
  'csrf',
  'accesstoken',
  'password',
  'passwordhash',
  'refreshtoken',
  'resettoken',
  'secret',
  'token',
  'rawtoken',
  'newpassword',
]);

const SECRET_VALUE =
  /(bearer\s+\S+|eyj[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|(?:password|token|secret|api[_-]?key)=[^\s;]+)/i;

const MAX_DEPTH = 5;
const MAX_ENTRIES = 30;
const MAX_STRING_LENGTH = 500;

const normalizeKey = (key: string) =>
  key.toLowerCase().replace(/[^a-z0-9]/g, '');

function redactString(value: string): string {
  const safe = SECRET_VALUE.test(value) ? REDACTED : value;
  return safe.length > MAX_STRING_LENGTH
    ? `${safe.slice(0, MAX_STRING_LENGTH)}${TRUNCATED}`
    : safe;
}

/**
 * Aplica uma denylist recursiva antes de qualquer auditoria ser persistida.
 * Nunca confia no produtor do evento: segredos são removidos aqui, no ponto
 * de gravação.
 */
export function redactAuditMetadata(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= MAX_DEPTH) return TRUNCATED;
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return TRUNCATED;
  seen.add(value);

  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ENTRIES)
      .map((item) => redactAuditMetadata(item, depth + 1, seen))
      .concat(value.length > MAX_ENTRIES ? [TRUNCATED] : []);
  }

  const result: Record<string, unknown> = {};
  const entries = Object.entries(value as Record<string, unknown>).slice(
    0,
    MAX_ENTRIES,
  );
  for (const [key, item] of entries) {
    result[key] = SENSITIVE_KEYS.has(normalizeKey(key))
      ? REDACTED
      : redactAuditMetadata(item, depth + 1, seen);
  }
  if (Object.keys(value as Record<string, unknown>).length > MAX_ENTRIES) {
    result.__truncated__ = TRUNCATED;
  }
  return result;
}
