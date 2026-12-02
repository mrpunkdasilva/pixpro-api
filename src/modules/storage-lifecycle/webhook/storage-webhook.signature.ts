import { createHash, timingSafeEqual } from 'node:crypto';

export type SignatureAlgorithm = 'sha1' | 'sha256';

export type SignatureFailureReason =
  | 'missing_secret'
  | 'missing_headers'
  | 'invalid_timestamp'
  | 'expired_timestamp'
  | 'signature_mismatch';

export type SignatureVerificationResult =
  { valid: true } | { valid: false; reason: SignatureFailureReason };

export interface VerifyStorageWebhookInput {
  rawBody: Buffer;
  timestamp?: string;
  signature?: string;
  secret: string | null;
  algorithm: SignatureAlgorithm;
  toleranceSeconds: number;
  nowMs?: number;
}

// Tolerância para relógios adiantados do lado do storage.
export const MAX_FUTURE_SKEW_SECONDS = 300;
const TIMESTAMP_PATTERN = /^\d{1,12}$/;

/**
 * Esquema do Cloudinary: hex(SHA(corpo bruto + X-Cld-Timestamp + segredo)).
 * Não é HMAC; o segredo é concatenado ao final antes do hash.
 */
export function computeStorageWebhookSignature(
  rawBody: Buffer,
  timestamp: string,
  secret: string,
  algorithm: SignatureAlgorithm,
): string {
  return createHash(algorithm)
    .update(rawBody)
    .update(timestamp)
    .update(secret)
    .digest('hex');
}

/** Valida assinatura e frescor do timestamp; nunca lança, devolve o motivo. */
export function verifyStorageWebhookSignature({
  rawBody,
  timestamp,
  signature,
  secret,
  algorithm,
  toleranceSeconds,
  nowMs = Date.now(),
}: VerifyStorageWebhookInput): SignatureVerificationResult {
  if (!secret) return { valid: false, reason: 'missing_secret' };
  if (!timestamp || !signature) {
    return { valid: false, reason: 'missing_headers' };
  }
  if (!TIMESTAMP_PATTERN.test(timestamp)) {
    return { valid: false, reason: 'invalid_timestamp' };
  }

  const ageSeconds = nowMs / 1000 - Number(timestamp);
  if (ageSeconds > toleranceSeconds || ageSeconds < -MAX_FUTURE_SKEW_SECONDS) {
    return { valid: false, reason: 'expired_timestamp' };
  }

  const expected = Buffer.from(
    computeStorageWebhookSignature(rawBody, timestamp, secret, algorithm),
  );
  const received = Buffer.from(signature.trim().toLowerCase());
  // timingSafeEqual exige o mesmo tamanho; comparar o tamanho não vaza o segredo.
  if (
    expected.length !== received.length ||
    !timingSafeEqual(expected, received)
  ) {
    return { valid: false, reason: 'signature_mismatch' };
  }
  return { valid: true };
}
