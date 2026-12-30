import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, httpMonitor, makeApp, signUp, type TestApp } from './helpers.js';

let t: TestApp;
let ada: Client;
let slug: string;

beforeAll(async () => {
  t = await makeApp();
  ada = await signUp(t.app, 'ada@example.com');
  slug = (await ada.get('/api/auth/me')).json().statusSlug;
});
afterAll(() => t.close());

describe('public status page', () => {
  it('shows only public, running monitors, and never reveals a target', async () => {
    const shown = (await ada.post('/api/monitors', httpMonitor('http://127.0.0.1:9/secret-path-xyz', { name: 'Website', public: true }))).json();
    const hidden = (await ada.post('/api/monitors', httpMonitor('http://127.0.0.1:9/internal', { name: 'Internal admin' }))).json();
    const paused = (await ada.post('/api/monitors', httpMonitor('http://127.0.0.1:9/old', { name: 'Paused one', public: true }))).json();
    await ada.patch(`/api/monitors/${paused.id}`, { paused: true });

    await t.db.query('insert into checks (monitor_id, ok, latency_ms) values ($1, true, 40), ($1, true, 50), ($1, false, null)', [shown.id]);
    await t.db.query("insert into incidents (monitor_id, started_at, reason) values ($1, now(), 'visible'), ($2, now(), 'must not leak')", [shown.id, hidden.id]);

    const res = await new Client(t.app).get(`/api/status/${slug}`); // no session at all
    expect(res.statusCode).toBe(200);
    const body = res.json();

    expect(body.monitors).toHaveLength(1);
    expect(body.monitors[0]).toMatchObject({ name: 'Website', kind: 'http', recent: [true, true, false] });
    expect(body.monitors[0].uptime24h).toBeCloseTo(2 / 3);
    expect(Object.keys(body.monitors[0]).sort()).toEqual(['kind', 'name', 'recent', 'status', 'uptime24h', 'uptime30d']);
    expect(body.incidents.map((i: { reason: string }) => i.reason)).toEqual(['visible']);

    const text = res.body;
    for (const secret of ['secret-path-xyz', '127.0.0.1', 'Internal admin', 'must not leak', 'Paused one', 'ada@example.com']) {
      expect(text).not.toContain(secret);
    }
    expect(res.headers['cache-control']).toBe('public, max-age=15');
  });

  it.each(['nope1234', 'UPPERCASE1', '../etc/passwd', 'a', 'x'.repeat(40), '000000000000'])('returns 404 for %j', async (bad) => {
    expect((await new Client(t.app).get(`/api/status/${encodeURIComponent(bad)}`)).statusCode).toBe(404);
  });
});

describe('config', () => {
  it('publishes the limits the forms need and nothing else', async () => {
    const res = await new Client(t.app).get('/api/config');
    expect(res.json()).toEqual({ minIntervalSeconds: 1, maxMonitorsPerUser: 10, allowRegistration: true });
  });
});

describe('response headers', () => {
  it('locks down what a page may load', async () => {
    const res = await new Client(t.app).get('/api/health');
    expect(res.json()).toEqual({ ok: true });
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('returns JSON errors for unknown API paths and bad bodies', async () => {
    const missing = await new Client(t.app).get('/api/nothing-here');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('not_found');

    const form = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: 'email=a', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(form.statusCode).toBe(415);
    expect(form.json().error.code).toBe('unsupported_media_type');
    const text = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: 'email=a', headers: { 'content-type': 'text/plain' } });
    expect(text.statusCode).toBe(400); // Fastify parses text/plain as a string; the schema then rejects it
    expect(text.json().error.code).toBe('validation_error');
    const badJson = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: '{nope', headers: { 'content-type': 'application/json' } });
    expect(badJson.statusCode).toBe(400);
    expect(badJson.json().error.code).toBe('bad_request');
  });
});
