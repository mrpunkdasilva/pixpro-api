import { scrypt, timingSafeEqual } from 'node:crypto';
import * as bcrypt from 'bcryptjs';

export async function verifyPassword(
  password: string,
  hash: string,
): Promise<boolean> {
  // POST /users grava scrypt como salt:chave. Cadastro e reset usam bcrypt.
  const scryptHash = /^([a-f0-9]{32}):([a-f0-9]{128})$/.exec(hash);
  if (!scryptHash) return bcrypt.compare(password, hash);

  const [, salt, key] = scryptHash;
  const expected = Buffer.from(key, 'hex');
  const actual = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, expected.length, (error, key) => {
      if (error) return reject(error);
      resolve(key);
    });
  });
  return timingSafeEqual(actual, expected);
}
