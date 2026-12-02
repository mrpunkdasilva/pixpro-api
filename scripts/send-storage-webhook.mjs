#!/usr/bin/env node
// Envia uma notificação de storage assinada como o Cloudinary, para testar
// POST /api/storage/webhooks localmente. Uso apenas em desenvolvimento.
//
//   node scripts/send-storage-webhook.mjs upload <storageKey>
//   node scripts/send-storage-webhook.mjs delete <storageKey>
//
// Opções:
//   --twice           envia o MESMO corpo duas vezes (testa idempotência)
//   --secret <valor>  assina com outro segredo (testa 401)
//   --old             usa timestamp de 3h atrás (testa replay → 401)
//   --url <url>       padrão https://localhost:3000/api/storage/webhooks
//
// O segredo vem de STORAGE_WEBHOOK_SECRET (ambiente ou .env) ou, na falta,
// de CLOUDINARY_API_SECRET.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const positional = args.filter(
  (arg, i) => !arg.startsWith('--') && !['--secret', '--url'].includes(args[i - 1]),
);
const [type, storageKey] = positional;

if (!['upload', 'delete'].includes(type) || !storageKey) {
  console.error(
    'Uso: node scripts/send-storage-webhook.mjs <upload|delete> <storageKey> [--twice] [--secret x] [--old] [--url u]',
  );
  process.exit(1);
}

for (const file of ['.env.local', '.env']) {
  if (existsSync(file)) process.loadEnvFile(file);
}

const secret =
  option('secret') ||
  process.env.STORAGE_WEBHOOK_SECRET ||
  process.env.CLOUDINARY_API_SECRET;
if (!secret) {
  console.error('Defina STORAGE_WEBHOOK_SECRET no .env ou use --secret.');
  process.exit(1);
}
const algorithm =
  process.env.STORAGE_WEBHOOK_SIGNATURE_ALGORITHM === 'sha256'
    ? 'sha256'
    : 'sha1';
const url = new URL(
  option('url') ||
    `https://localhost:${process.env.PORT || 3000}/api/storage/webhooks`,
);

const payload =
  type === 'upload'
    ? { notification_type: 'upload', public_id: storageKey, resource_type: 'raw' }
    : {
        notification_type: 'delete',
        resources: [{ public_id: storageKey, resource_type: 'raw' }],
      };
const body = JSON.stringify({ ...payload, request_id: randomUUID() });

function send() {
  const timestamp = String(
    Math.floor(Date.now() / 1000) - (flag('old') ? 3 * 3600 : 0),
  );
  const signature = createHash(algorithm)
    .update(body + timestamp + secret)
    .digest('hex');
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;

  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'POST',
        // Certificado local é autoassinado.
        rejectUnauthorized: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-Cld-Timestamp': timestamp,
          'X-Cld-Signature': signature,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          console.log(`HTTP ${res.statusCode} ${data}`);
          resolve();
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

await send();
if (flag('twice')) await send();
