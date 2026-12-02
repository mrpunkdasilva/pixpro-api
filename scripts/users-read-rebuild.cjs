// Executar com URIs explícitas; não lê .env nem imprime credenciais.
const mongoose = require('mongoose');
const { UserSchema } = require('../dist/modules/users/schemas/user.schema');
const {
  UserProjectionSchema,
} = require('../dist/modules/users/cqrs/user-projection.schema');

async function main() {
  if (!process.env.MONGODB_URI || !process.env.MONGODB_READ_URI) {
    throw new Error('Set MONGODB_URI and MONGODB_READ_URI explicitly');
  }
  const write = mongoose.createConnection(process.env.MONGODB_URI);
  const read = mongoose.createConnection(process.env.MONGODB_READ_URI);
  try {
    await Promise.all([write.asPromise(), read.asPromise()]);
    const users = write.model('User', UserSchema);
    const projections = read.model('UserProjection', UserProjectionSchema);
    // createIndexes não remove índices existentes.
    await Promise.all([users.createIndexes(), projections.createIndexes()]);
    await users.collection.updateMany(
      { revision: { $exists: false } },
      { $set: { revision: 1 } },
    );
    const result = await users.collection.updateMany(
      {},
      { $set: { projectionPending: true } },
    );
    console.log(`Users queued for projection: ${result.matchedCount}`);
  } finally {
    await Promise.allSettled([write.close(), read.close()]);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
