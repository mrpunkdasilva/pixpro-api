#!/usr/bin/env node
// Cria uma galeria conhecida para testar manualmente os filtros e a ordenação
// da US-049 (coleção docs/postman/us-049-image-filter-sort.postman_collection.json).
// Uso apenas em desenvolvimento.
//
//   node scripts/seed-us049-gallery.mjs <email>
//
// O usuário precisa existir (registre-o antes pela API). O script remove as
// imagens criadas por uma execução anterior e insere as 7 abaixo direto no
// MongoDB, porque a API não permite escolher a data de upload nem o aiStatus.
// Os arquivos não existem no storage: as miniaturas não carregam. As imagens
// são gravadas de forma que o job de expiração não as altere.
//
// MONGODB_URI vem do ambiente ou do .env.
import { existsSync } from 'node:fs';
import mongoose from 'mongoose';

const SEED_PREFIX = 'seed/us049/';

// `aiStatus: undefined` simula uma imagem anterior ao campo.
const IMAGES = [
  { name: 'Bosque.jpg', size: 3_000_000, at: '2026-11-02T10:00:00Z', status: 'DONE', ai: 'DONE' },
  { name: 'árvore.jpg', size: 1_000_000, at: '2026-11-10T08:00:00Z', status: 'DONE', ai: 'DONE' },
  { name: 'Cachoeira.jpg', size: 5_000_000, at: '2026-11-10T23:30:00Z', status: 'FAILED', ai: 'FAILED' },
  { name: 'duna.jpg', size: 2_000_000, at: '2026-11-20T15:00:00Z', status: 'DONE', ai: 'NOT_REQUESTED' },
  { name: 'Estrela.png', size: 4_000_000, at: '2026-10-15T12:00:00Z', status: 'PROCESSING', ai: 'PENDING' },
  { name: 'farol.webp', size: 6_000_000, at: '2026-10-01T09:00:00Z', status: 'UPLOADED', ai: undefined },
  { name: 'Geada.jpg', size: 2_500_000, at: '2026-11-15T00:00:00Z', status: 'EXPIRED', ai: 'NOT_REQUESTED' },
];

// Mesma regra de normalizeImageName em image.schema.ts.
const normalize = (value) =>
  value.trim().normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const mimeOf = (name) =>
  ({ png: 'image/png', webp: 'image/webp' })[name.split('.').pop()] ?? 'image/jpeg';

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error('Uso: node scripts/seed-us049-gallery.mjs <email>');
  process.exit(1);
}

for (const file of ['.env.local', '.env']) {
  if (existsSync(file)) process.loadEnvFile(file);
}
const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error('Defina MONGODB_URI (ambiente ou .env).');
  process.exit(1);
}

await mongoose.connect(uri);
try {
  const db = mongoose.connection.db;
  const user = await db.collection('users').findOne({ email });
  if (!user) {
    console.error(`Usuário ${email} não encontrado. Registre-o pela API antes.`);
    process.exitCode = 1;
  } else {
    const images = db.collection('images');
    const removed = await images.deleteMany({
      ownerId: user._id,
      storageKey: { $regex: `^${SEED_PREFIX}` },
    });

    // Bancos antigos podem ter um índice único `imageId_1` de um schema
    // anterior; sem um valor único, a segunda imagem colidiria em null.
    const legacyImageIdIndex = (await images.indexes()).some(
      (index) => index.unique && index.key?.imageId !== undefined,
    );

    const docs = IMAGES.map((image, index) => {
      const createdAt = new Date(image.at);
      const storageKey = `${SEED_PREFIX}${index + 1}-${normalize(image.name)}`;
      const _id = new mongoose.Types.ObjectId();
      const doc = {
        _id,
        ...(legacyImageIdIndex ? { imageId: _id.toString() } : {}),
        ownerId: user._id,
        projectId: null,
        batchId: null,
        folderId: null,
        position: 0,
        originalName: image.name,
        searchName: normalize(image.name),
        mimeType: mimeOf(image.name),
        sizeBytes: image.size,
        storageKey,
        url: `https://cdn.invalid/${storageKey}`,
        status: image.status,
        deleted: false,
        // Confirmada pelo storage: o job de expiração não a marca como
        // UPLOAD_MISSING.
        storageConfirmedAt: createdAt,
        deletionRequestedAt: null,
        storagePurgedAt: null,
        createdAt,
        updatedAt: createdAt,
      };
      if (image.ai) doc.aiStatus = image.ai;
      if (image.status === 'FAILED') {
        // failedAt nulo tira a falha da varredura de abandonadas do job.
        Object.assign(doc, {
          failureCode: 'PROCESSING_FAILED',
          failureReason: 'Falha simulada pelo seed da US-049',
          failedAt: null,
        });
      }
      if (image.status === 'EXPIRED') {
        Object.assign(doc, { failureCode: 'OBJECT_DELETED', expiredAt: createdAt });
      }
      return doc;
    });
    await images.insertMany(docs);

    console.log(
      `${removed.deletedCount} imagens antigas do seed removidas; ${docs.length} inseridas para ${email}.`,
    );
    console.table(
      IMAGES.map(({ name, size, at, status, ai }) => ({
        name,
        sizeBytes: size,
        createdAt: at,
        status,
        aiStatus: ai ?? '(sem campo)',
      })),
    );
  }
} finally {
  await mongoose.disconnect();
}
