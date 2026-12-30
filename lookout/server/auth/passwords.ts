import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: ScryptOptions,
) => Promise<Buffer>;

// One of the equivalent scrypt configurations in OWASP's Password Storage Cheat Sheet (N=2^15, r=8, p=3):
// about 200 ms and 32 MiB per hash. N=2^17, p=1 is the other listed option, but it needs 128 MiB per sign-in.
const PARAMS = { N: 32_768, r: 8, p: 3 } as const;
const KEY_LENGTH = 64;
// Node refuses scrypt above 32 MiB by default, and these parameters sit right at that line.
const MAX_MEMORY = 64 * 1024 * 1024;

/** Format: scrypt$N$r$p$salt$hash. Parameters travel with each hash, so they can be raised later and old hashes still verify. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, { ...PARAMS, maxmem: MAX_MEMORY });
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, n, r, p, salt, hash] = stored.split('$');
  if (algorithm !== 'scrypt' || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const [cost, blockSize, parallelism] = [Number(n), Number(r), Number(p)];
  if (![cost, blockSize, parallelism].every(Number.isInteger) || expected.length === 0) return false;
  try {
    const actual = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, {
      N: cost,
      r: blockSize,
      p: parallelism,
      maxmem: MAX_MEMORY,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false; // parameters scrypt rejects (not a power of two, too much memory): a bad row must not become a 500
  }
}

let dummy: Promise<string> | undefined;

/**
 * Burns the same CPU as a real check. Run it when the email is unknown so
 * response time does not reveal which emails have accounts.
 */
export async function verifyAgainstDummy(password: string): Promise<false> {
  dummy ??= hashPassword('not-a-real-password');
  await verifyPassword(password, await dummy);
  return false;
}
