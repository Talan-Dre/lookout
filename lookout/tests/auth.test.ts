import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, PASSWORD, makeApp, signUp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await makeApp();
});
afterAll(() => t.close());

describe('registration', () => {
  it('creates an account, signs in and sets a hardened cookie', async () => {
    const client = new Client(t.app);
    const res = await client.post('/api/auth/register', { email: 'First@Example.com', password: PASSWORD });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ email: 'first@example.com', statusSlug: expect.stringMatching(/^[a-f0-9]{12}$/) });

    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure'); // test config runs over plain http

    const me = await client.get('/api/auth/me');
    expect(me.json()).toMatchObject({ email: 'first@example.com' });
  });

  it('refuses a duplicate email, ignoring case', async () => {
    await signUp(t.app, 'dupe@example.com');
    const res = await new Client(t.app).post('/api/auth/register', { email: 'DUPE@example.com', password: PASSWORD });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('email_taken');
  });

  it.each([
    [{ email: 'nope', password: PASSWORD }, 'email'],
    [{ email: 'a@example.com', password: 'short' }, 'password'],
    [{ email: 'a@example.com' }, 'password'],
    [{}, 'email'],
  ])('rejects %j with a message naming %s', async (body, field) => {
    const res = await new Client(t.app).post('/api/auth/register', body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain(field);
  });

  it('can be switched off', async () => {
    const closed = await makeApp({ allowRegistration: false });
    const res = await new Client(closed.app).post('/api/auth/register', { email: 'x@example.com', password: PASSWORD });
    expect(res.statusCode).toBe(403);
    await closed.close();
  });

  it('marks the cookie Secure when configured for HTTPS', async () => {
    const secure = await makeApp({ cookieSecure: true });
    const res = await new Client(secure.app).post('/api/auth/register', { email: 's@example.com', password: PASSWORD });
    expect(String(res.headers['set-cookie'])).toContain('Secure');
    await secure.close();
  });
});

describe('storage', () => {
  it('never stores a password or a usable session token', async () => {
    const client = await signUp(t.app, 'stored@example.com');
    const token = client.cookie!.split('=')[1]!;
    const [user] = await t.db.query<{ password_hash: string }>('select password_hash from users where email = $1', ['stored@example.com']);
    expect(user!.password_hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(user!.password_hash).not.toContain(PASSWORD);

    const sessions = await t.db.query<{ token_hash: string }>('select token_hash from sessions');
    expect(sessions.map((s) => s.token_hash)).not.toContain(token);
    expect(sessions.every((s) => /^[a-f0-9]{64}$/.test(s.token_hash))).toBe(true);
  });
});

describe('login and logout', () => {
  it('signs in with the right password only', async () => {
    await signUp(t.app, 'login@example.com');
    const wrong = await new Client(t.app).post('/api/auth/login', { email: 'login@example.com', password: 'not the password' });
    const unknown = await new Client(t.app).post('/api/auth/login', { email: 'nobody@example.com', password: PASSWORD });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    // Same message either way, so the form cannot be used to find out who has an account.
    expect(wrong.json()).toEqual(unknown.json());

    const client = new Client(t.app);
    const ok = await client.post('/api/auth/login', { email: ' Login@Example.com ', password: PASSWORD });
    expect(ok.statusCode).toBe(200);
    expect((await client.get('/api/auth/me')).statusCode).toBe(200);
  });

  it('logout ends the session on the server, not just in the browser', async () => {
    const client = await signUp(t.app, 'logout@example.com');
    const stolen = client.cookie!;
    expect((await client.post('/api/auth/logout')).statusCode).toBe(204);
    expect(client.cookie).toBeUndefined();

    const replay = new Client(t.app);
    replay.cookie = stolen;
    expect((await replay.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('rejects an expired session', async () => {
    const client = await signUp(t.app, 'expired@example.com');
    await t.db.query("update sessions set expires_at = now() - interval '1 minute'");
    expect((await client.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('rejects a forged cookie', async () => {
    const client = new Client(t.app);
    client.cookie = 'lookout_sid=made-up-token';
    expect((await client.get('/api/monitors')).statusCode).toBe(401);
  });
});

describe('rate limiting', () => {
  it('slows down repeated sign-up attempts from one address', async () => {
    const limited = await makeApp({ rateLimit: true });
    const client = new Client(limited.app);
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await client.post('/api/auth/register', {})).statusCode);
    expect(codes.slice(0, 5)).toEqual([400, 400, 400, 400, 400]);
    expect(codes.slice(5)).toEqual([429, 429]);
    await limited.close();
  });
});
