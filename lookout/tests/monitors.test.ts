import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, httpMonitor, makeApp, signUp, startTarget, type Target, type TestApp } from './helpers.js';

let t: TestApp;
let target: Target;
let ada: Client;
let grace: Client;

beforeAll(async () => {
  t = await makeApp({ minIntervalSeconds: 5 });
  target = await startTarget();
  ada = await signUp(t.app, 'ada@example.com');
  grace = await signUp(t.app, 'grace@example.com');
});
afterAll(async () => {
  await target.close();
  await t.close();
});

const create = async (client: Client, body: object) => {
  const res = await client.post('/api/monitors', body);
  expect(res.statusCode).toBe(201);
  return res.json();
};

describe('creating and listing', () => {
  it('creates a monitor with sensible defaults', async () => {
    const monitor = await create(ada, httpMonitor(target.url, { name: 'Marketing site' }));
    expect(monitor).toMatchObject({
      name: 'Marketing site',
      kind: 'http',
      status: 'pending',
      timeoutMs: 5000,
      expectedStatus: null,
      public: false,
      paused: false,
      lastCheckedAt: null,
      uptime24h: null,
      recent: [],
    });
    expect(monitor.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('lists only your own monitors', async () => {
    await create(grace, httpMonitor(target.url, { name: 'Grace only' }));
    const mine = (await ada.get('/api/monitors')).json();
    const hers = (await grace.get('/api/monitors')).json();
    expect(mine.map((m: { name: string }) => m.name)).not.toContain('Grace only');
    expect(hers.map((m: { name: string }) => m.name)).toEqual(['Grace only']);
  });

  it('requires a session', async () => {
    const anon = new Client(t.app);
    expect((await anon.get('/api/monitors')).statusCode).toBe(401);
    expect((await anon.post('/api/monitors', httpMonitor(target.url))).statusCode).toBe(401);
  });
});

describe('ownership', () => {
  it("returns 404, never 403, for someone else's monitor and changes nothing", async () => {
    const { id } = await create(ada, httpMonitor(target.url, { name: 'Ada private' }));
    const attempts = [
      grace.get(`/api/monitors/${id}`),
      grace.patch(`/api/monitors/${id}`, { name: 'hijacked' }),
      grace.delete(`/api/monitors/${id}`),
      grace.post(`/api/monitors/${id}/check`),
    ];
    for (const res of await Promise.all(attempts)) expect(res.statusCode).toBe(404);

    const still = (await ada.get(`/api/monitors/${id}`)).json();
    expect(still.name).toBe('Ada private');
  });

  it('treats a malformed id as not found rather than a server error', async () => {
    expect((await ada.get('/api/monitors/not-a-uuid')).statusCode).toBe(404);
    expect((await ada.delete("/api/monitors/1' or '1'='1")).statusCode).toBe(404);
  });
});

describe('validation', () => {
  it.each([
    ['unknown kind', { kind: 'smtp' }, 'kind'],
    ['empty name', { name: '   ' }, 'name'],
    ['overlong name', { name: 'x'.repeat(81) }, 'name'],
    ['interval below the minimum', { intervalSeconds: 4 }, 'between 5 and 3600'],
    ['interval above the maximum', { intervalSeconds: 3601 }, 'between 5 and 3600'],
    ['fractional interval', { intervalSeconds: 10.5 }, 'whole number'],
    ['timeout too small', { timeoutMs: 100 }, 'timeout'],
    ['not a url', { target: 'example.com' }, 'full URL'],
    ['wrong scheme', { target: 'ftp://example.com' }, 'http'],
    ['credentials in the url', { target: 'https://u:p@example.com' }, 'username'],
    ['tcp without a port', { kind: 'tcp', target: 'example.com' }, 'host:port'],
  ])('rejects %s', async (_label, patch, message) => {
    const res = await ada.post('/api/monitors', { ...httpMonitor(target.url), ...patch });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain(message);
  });

  it('enforces the per-user monitor cap', async () => {
    const capped = await makeApp({ maxMonitorsPerUser: 2 });
    const user = await signUp(capped.app);
    await create(user, httpMonitor(target.url));
    await create(user, httpMonitor(target.url));
    const third = await user.post('/api/monitors', httpMonitor(target.url));
    expect(third.statusCode).toBe(409);
    expect(third.json().error.code).toBe('monitor_limit');
    await capped.close();
  });
});

describe('private targets (SSRF)', () => {
  it('are rejected at creation unless the operator allows them', async () => {
    const strict = await makeApp({ allowPrivateTargets: false });
    const user = await signUp(strict.app);
    const refused = [
      httpMonitor('http://127.0.0.1/'),
      httpMonitor('http://localhost:3000/'),
      httpMonitor('http://localhost./'),
      httpMonitor('http://169.254.169.254/latest/meta-data/'),
      httpMonitor('http://[::1]/'),
      httpMonitor('http://[::ffff:7f00:1]/'),
      httpMonitor('http://2130706433/'),
      httpMonitor('http://0x7f.1/'),
      httpMonitor('http://10.0.0.5:8080/admin'),
      { kind: 'tcp', name: 'ssh', target: '192.168.1.1:22', intervalSeconds: 60 },
    ];
    for (const body of refused) {
      const res = await user.post('/api/monitors', body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json().error.code).toBe('invalid_target');
    }
    const fine = await user.post('/api/monitors', httpMonitor('https://example.com/health'));
    expect(fine.statusCode).toBe(201);
    await strict.close();
  });

  it('cannot be reached by editing an existing monitor', async () => {
    const strict = await makeApp({ allowPrivateTargets: false });
    const user = await signUp(strict.app);
    const { id } = await create(user, httpMonitor('https://example.com'));
    const res = await user.patch(`/api/monitors/${id}`, { target: 'http://169.254.169.254/' });
    expect(res.statusCode).toBe(400);
    await strict.close();
  });
});

describe('updating and deleting', () => {
  it('edits fields, pauses and resumes', async () => {
    const { id } = await create(ada, httpMonitor(target.url));
    const renamed = (await ada.patch(`/api/monitors/${id}`, { name: 'Renamed', public: true, expectedStatus: 204 })).json();
    expect(renamed).toMatchObject({ name: 'Renamed', public: true, expectedStatus: 204 });
    expect((await ada.patch(`/api/monitors/${id}`, { paused: true })).json().paused).toBe(true);
    expect((await ada.patch(`/api/monitors/${id}`, { paused: false })).json().paused).toBe(false);
  });

  it('rejects empty, unknown and kind-changing updates', async () => {
    const { id } = await create(ada, httpMonitor(target.url));
    expect((await ada.patch(`/api/monitors/${id}`, {})).statusCode).toBe(400);
    expect((await ada.patch(`/api/monitors/${id}`, { userId: 'someone-else' })).statusCode).toBe(400);
    expect((await ada.patch(`/api/monitors/${id}`, { kind: 'tcp' })).statusCode).toBe(400);
    expect((await ada.patch(`/api/monitors/${id}`, { intervalSeconds: 1 })).statusCode).toBe(400);
  });

  it('starts from a clean slate when the target changes', async () => {
    const { id } = await create(ada, httpMonitor(target.url));
    await t.db.query("update monitors set status = 'down', consecutive_failures = 3 where id = $1", [id]);
    await t.db.query("insert into incidents (monitor_id, started_at, reason) values ($1, now(), 'old problem')", [id]);

    const after = (await ada.patch(`/api/monitors/${id}`, { target: `${target.url}other` })).json();
    expect(after.status).toBe('pending');
    const [row] = await t.db.query<{ consecutive_failures: number }>('select consecutive_failures from monitors where id = $1', [id]);
    expect(row!.consecutive_failures).toBe(0);
    const open = await t.db.query('select 1 from incidents where monitor_id = $1 and resolved_at is null', [id]);
    expect(open).toHaveLength(0);
  });

  it('deletes a monitor together with its history', async () => {
    const { id } = await create(ada, httpMonitor(target.url));
    await t.db.query('insert into checks (monitor_id, ok, latency_ms) values ($1, true, 10)', [id]);
    await t.db.query("insert into incidents (monitor_id, started_at) values ($1, now())", [id]);

    expect((await ada.delete(`/api/monitors/${id}`)).statusCode).toBe(204);
    expect((await ada.delete(`/api/monitors/${id}`)).statusCode).toBe(404);
    expect(await t.db.query('select 1 from checks where monitor_id = $1', [id])).toHaveLength(0);
    expect(await t.db.query('select 1 from incidents where monitor_id = $1', [id])).toHaveLength(0);
  });
});

describe('detail', () => {
  it('reports uptime, latency, recent checks and incidents', async () => {
    const { id } = await create(ada, httpMonitor(target.url, { name: 'Detail' }));
    await t.db.query(
      `insert into checks (monitor_id, ok, latency_ms, status_code, error, checked_at) values
         ($1, true, 100, 200, null, now() - interval '3 minutes'),
         ($1, false, null, 500, 'Expected 2xx or 3xx, got 500', now() - interval '2 minutes'),
         ($1, true, 300, 200, null, now() - interval '1 minute')`,
      [id],
    );
    await t.db.query("insert into incidents (monitor_id, started_at, resolved_at, reason) values ($1, now() - interval '2 minutes', now() - interval '1 minute', 'boom')", [id]);

    const detail = (await ada.get(`/api/monitors/${id}`)).json();
    expect(detail.uptime30d).toBeCloseTo(2 / 3);
    expect(detail.uptime7d).toBeCloseTo(2 / 3);
    expect(detail.avgLatencyMs24h).toBe(200);
    expect(detail.checks.map((c: { ok: boolean }) => c.ok)).toEqual([true, false, true]); // newest first
    expect(detail.recent).toEqual([true, false, true]); // oldest first, for the heartbeat strip
    expect(detail.incidents).toEqual([
      expect.objectContaining({ monitorName: 'Detail', reason: 'boom', resolvedAt: expect.any(String) }),
    ]);
  });
});

describe('check now', () => {
  it('runs a check immediately and applies the failure threshold', async () => {
    const { id } = await create(ada, httpMonitor(target.url));

    target.setStatus(200);
    const first = (await ada.post(`/api/monitors/${id}/check`)).json();
    expect(first.check).toMatchObject({ ok: true, statusCode: 200 });
    expect(first.monitor).toMatchObject({ status: 'up', recent: [true] });

    target.setStatus(500);
    const blip = (await ada.post(`/api/monitors/${id}/check`)).json();
    expect(blip.check).toMatchObject({ ok: false, statusCode: 500, error: 'Expected 2xx or 3xx, got 500' });
    expect(blip.monitor.status).toBe('up'); // one failure is not an outage

    const outage = (await ada.post(`/api/monitors/${id}/check`)).json();
    expect(outage.monitor.status).toBe('down');
    target.setStatus(200);
  });
});
