import { createHash } from 'node:crypto';
import {
  computeStorageWebhookSignature,
  MAX_FUTURE_SKEW_SECONDS,
  verifyStorageWebhookSignature,
  VerifyStorageWebhookInput,
} from './storage-webhook.signature';

const SECRET = 'cloudinary-api-secret';
const BODY = Buffer.from('{"notification_type":"upload","public_id":"a.jpg"}');
const NOW_MS = 1_700_000_000_000;
const TIMESTAMP = String(NOW_MS / 1000 - 10);

const input = (
  overrides: Partial<VerifyStorageWebhookInput> = {},
): VerifyStorageWebhookInput => ({
  rawBody: BODY,
  timestamp: TIMESTAMP,
  signature: computeStorageWebhookSignature(BODY, TIMESTAMP, SECRET, 'sha1'),
  secret: SECRET,
  algorithm: 'sha1',
  toleranceSeconds: 7200,
  nowMs: NOW_MS,
  ...overrides,
});

describe('storage webhook signature', () => {
  it('segue o esquema do Cloudinary: SHA(corpo + timestamp + segredo)', () => {
    const expected = createHash('sha1')
      .update(`${BODY.toString()}${TIMESTAMP}${SECRET}`)
      .digest('hex');

    expect(
      computeStorageWebhookSignature(BODY, TIMESTAMP, SECRET, 'sha1'),
    ).toBe(expected);
  });

  it('aceita uma assinatura válida e recente (sha1 e sha256)', () => {
    expect(verifyStorageWebhookSignature(input())).toEqual({ valid: true });
    expect(
      verifyStorageWebhookSignature(
        input({
          algorithm: 'sha256',
          signature: computeStorageWebhookSignature(
            BODY,
            TIMESTAMP,
            SECRET,
            'sha256',
          ).toUpperCase(),
        }),
      ),
    ).toEqual({ valid: true });
  });

  it.each([
    ['segredo não configurado', { secret: null }, 'missing_secret'],
    ['sem timestamp', { timestamp: undefined }, 'missing_headers'],
    ['sem assinatura', { signature: undefined }, 'missing_headers'],
    ['timestamp não numérico', { timestamp: '12a' }, 'invalid_timestamp'],
    [
      'timestamp fora da tolerância',
      { timestamp: String(NOW_MS / 1000 - 7201) },
      'expired_timestamp',
    ],
    [
      'timestamp no futuro',
      { timestamp: String(NOW_MS / 1000 + MAX_FUTURE_SKEW_SECONDS + 1) },
      'expired_timestamp',
    ],
    [
      'assinatura de outro corpo',
      { rawBody: Buffer.from('{}') },
      'signature_mismatch',
    ],
    ['assinatura truncada', { signature: 'abc' }, 'signature_mismatch'],
    ['segredo diferente', { secret: 'outro-segredo' }, 'signature_mismatch'],
  ] as const)('rejeita %s', (_label, overrides, reason) => {
    expect(verifyStorageWebhookSignature(input(overrides))).toEqual({
      valid: false,
      reason,
    });
  });
});
