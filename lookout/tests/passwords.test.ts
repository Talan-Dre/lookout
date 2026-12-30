import { randomBytes, scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '../server/auth/passwords.js';

describe('passwords', () => {
  it('verifies the right password and rejects others', async () => {
    const stored = await hashPassword('correct horse battery');
    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
    expect(await verifyPassword('correct horse batter', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('salts every hash', async () => {
    const [a, b] = await Promise.all([hashPassword('same password'), hashPassword('same password')]);
    expect(a).not.toBe(b);
  });

  it('still verifies hashes made with older, cheaper parameters', async () => {
    // What this app stored before the cost was raised. Raising it must not lock anyone out.
    const salt = randomBytes(16);
    const key = scryptSync('an older password', salt, 64, { N: 16_384, r: 8, p: 1 });
    const legacy = ['scrypt', 16_384, 8, 1, salt.toString('base64'), key.toString('base64')].join('$');
    expect(await verifyPassword('an older password', legacy)).toBe(true);
    expect(await verifyPassword('another password', legacy)).toBe(false);
  });

  it.each(['', 'plain text', 'bcrypt$12$abc$def', 'scrypt$16384$8$1$$', 'scrypt$x$y$z$a$b'])('treats %j as not a valid hash', async (stored) => {
    // Malformed stored values must fail closed. A rejected promise here would turn into a 500 on sign-in.
    expect(await verifyPassword('anything', stored).catch(() => 'threw')).toBe(false);
  });

  it('the dummy check always answers false', async () => {
    expect(await verifyAgainstDummy('anything')).toBe(false);
  });
});
