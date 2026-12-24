import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const OPTIONS: ScryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const scrypt = (password: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) =>
  scryptCb(password.normalize('NFKC'), salt, 32, OPTIONS, (err, key) => (err ? reject(err) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt1$${salt.toString('base64')}$${(await scrypt(password, salt)).toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [kind, salt, hash] = (stored ?? '').split('$');
  if (kind !== 'scrypt1' || !salt || !hash) {
    // Do the same slow work, so response time does not reveal which emails exist.
    await scrypt(password, randomBytes(16));
    return false;
  }
  return timingSafeEqual(await scrypt(password, Buffer.from(salt, 'base64')), Buffer.from(hash, 'base64'));
}
