import { describe, expect, it } from 'vitest';
import { guardedLookup, hostProblem, isPublicAddress } from '../server/checks/guard.js';
import { parseTarget } from '../server/checks/target.js';
import { fakeDns } from './helpers.js';

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1', '127.255.255.254', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.10',
    '169.254.169.254', // cloud metadata service
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '2001:db8::1', '64:ff9b::7f00:1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '0:0:0:0:0:ffff:a00:1',
    'not-an-ip', '', '999.1.1.1',
  ])('refuses %j', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.255.255', '172.32.0.1',
    '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808',
  ])('allows %j', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe('hostProblem', () => {
  it.each(['localhost', 'LOCALHOST', 'localhost.', 'app.localhost', '127.0.0.1', '[::1]', '10.0.0.1', '169.254.169.254'])(
    'rejects %j by default',
    (host) => expect(hostProblem(host, false)).toEqual(expect.any(String)),
  );
  it.each(['example.com', '8.8.8.8', 'db.internal-but-public.example'])('accepts %j', (host) => {
    expect(hostProblem(host, false)).toBeNull();
  });
  it('allows everything when private targets are enabled', () => {
    expect(hostProblem('127.0.0.1', true)).toBeNull();
  });
});

describe('guardedLookup', () => {
  const resolve = (allow: boolean, host: string) =>
    new Promise<{ error: NodeJS.ErrnoException | null; address: unknown }>((done) =>
      guardedLookup(allow)(host, {}, (error, address) => done({ error, address })),
    );

  it('refuses a name that resolves to a private address', async () => {
    const { error } = await resolve(false, 'localhost');
    expect(error?.code).toBe('EBLOCKED');
  });

  it('refuses when any returned address is private (the "all" form used by happy eyeballs)', async () => {
    const spy = fakeDns({ 'mixed.example': ['8.8.8.8', '10.0.0.5'] });
    try {
      const { error } = await new Promise<{ error: NodeJS.ErrnoException | null }>((done) =>
        guardedLookup(false)('mixed.example', { all: true }, (error) => done({ error })),
      );
      expect(error?.code).toBe('EBLOCKED');
    } finally {
      spy.mockRestore();
    }
  });

  it('lets private names through when the operator opted in', async () => {
    const { error, address } = await resolve(true, 'localhost');
    expect(error).toBeNull();
    expect(address).toBeTruthy();
  });
});

describe('parseTarget', () => {
  it('parses http and tcp targets', () => {
    const http = parseTarget('http', 'https://example.com/health?x=1');
    expect(http).toMatchObject({ ok: true, target: { kind: 'http', host: 'example.com' } });
    expect(parseTarget('tcp', 'db.example.com:5432')).toMatchObject({ ok: true, target: { host: 'db.example.com', port: 5432 } });
    expect(parseTarget('tcp', '[2001:4860:4860::8888]:53')).toMatchObject({ ok: true, target: { host: '2001:4860:4860::8888', port: 53 } });
  });

  it.each([
    ['http', 'example.com'],
    ['http', 'ftp://example.com'],
    ['http', 'file:///etc/passwd'],
    ['http', 'javascript:alert(1)'],
    ['http', 'https://user:pass@example.com'],
    ['tcp', 'example.com'],
    ['tcp', 'example.com:0'],
    ['tcp', 'example.com:70000'],
    ['tcp', 'exa mple.com:80'],
    ['tcp', 'https://example.com:80'],
  ] as const)('rejects %s target %j', (kind, target) => {
    expect(parseTarget(kind, target)).toMatchObject({ ok: false });
  });

  it('normalises sneaky IPv4 spellings before the guard sees them', () => {
    const parsed = parseTarget('http', 'http://2130706433/');
    expect(parsed).toMatchObject({ ok: true, target: { host: '127.0.0.1' } });
    expect(hostProblem('127.0.0.1', false)).toBeTruthy();
  });
});
