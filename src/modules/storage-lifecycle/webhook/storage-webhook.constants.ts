// Rota relativa ao prefixo global (/api). O corpo dessa rota é lido como
// Buffer (ver app.setup.ts) porque a assinatura é calculada sobre os bytes.
export const STORAGE_WEBHOOK_ROUTE = 'storage/webhooks';
export const STORAGE_WEBHOOK_MAX_BODY = '1mb';

export const STORAGE_WEBHOOK_TIMESTAMP_HEADER = 'x-cld-timestamp';
export const STORAGE_WEBHOOK_SIGNATURE_HEADER = 'x-cld-signature';
