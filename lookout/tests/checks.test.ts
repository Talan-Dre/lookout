import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { httpCheck } from '../server/checks/http.js';
import { RETRY_SECONDS, recordResult } from '../server/checks/runner.js';
import { tcpCheck } from '../server/checks/tcp.js';
import { openPglite, type Db } from '../server/db/index.js';
import { migrate } from '../server/db/migrate.js';
import { closedPort, fakeDns, insertMonitor, insertUser, startHangingTarget, startTarget, type Target } from './helpers.js';

let target: Target;
beforeAll(async () => {
  target = await startTarget();
});
afterAll(() => target.close());
afterEach(() => target.setStatus(200));

const opts = { timeoutMs: 2000, expectedStatus: null, allowPrivate: true };

describe('httpCheck', () => {
  it('is up for a 200 and reports latency', async () => {
    const result = await httpCheck(new URL(target.url), opts);
    expect(result).toMatchObject({ ok: true, statusCode: 200, error: null });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('is down for a 500, and says why', async () => {
    target.setStatus(500);
    expect(await httpCheck(new URL(target.url), opts)).toMatchObject({
      ok: false,
      statusCode: 500,
      error: 'Expected 2xx or 3xx, got 500',
    });
  });

  it('honours an expected status code', async () => {
    target.setStatus(404);
    expect((await httpCheck(new URL(target.url), { ...opts, expectedStatus: 404 })).ok).toBe(true);
    expect((await httpCheck(new URL(target.url), { ...opts, expectedStatus: 200 })).ok).toBe(false);
  });

  it('does not follow redirects, so a redirect cannot lead it somewhere internal', async () => {
    const elsewhere = await startTarget();
    target.setStatus(302, { location: elsewhere.url });
    const result = await httpCheck(new URL(target.url), opts);
    expect(result).toMatchObject({ ok: true, statusCode: 302 });
    expect(elsewhere.hits()).toBe(0);
    await elsewhere.close();
  });

  it('times out instead of hanging', async () => {
    const hanging = await startHangingTarget();
    const started = Date.now();
    const result = await httpCheck(new URL(hanging.url), { ...opts, timeoutMs: 500 });
    expect(result).toMatchObject({ ok: false, error: 'Timed out after 500 ms' });
    expect(Date.now() - started).toBeLessThan(3000);
    await hanging.close();
  });

  it('reports a refused connection plainly', async () => {
    const port = await closedPort();
    expect(await httpCheck(new URL(`http://127.0.0.1:${port}/`), opts)).toMatchObject({ ok: false, error: 'Connection refused' });
  });

  describe('with private targets disallowed', () => {
    const strict = { ...opts, allowPrivate: false };

    it('refuses an IP literal without connecting', async () => {
      const before = target.hits();
      const result = await httpCheck(new URL(target.url), strict);
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining('cannot be monitored') });
      expect(target.hits()).toBe(before);
    });

    it('stops DNS rebinding: an innocent-looking name that resolves to loopback is never contacted', async () => {
      const spy = fakeDns({ 'rebind.example': ['127.0.0.1'] });
      try {
        const before = target.hits();
        const url = new URL(`http://rebind.example:${target.port}/`);
        expect(await httpCheck(url, strict)).toMatchObject({ ok: false, error: expect.stringContaining('private or reserved') });
        expect(target.hits()).toBe(before);

        // The same name is fine when the operator opted in, which proves the block came from the guard.
        expect((await httpCheck(url, opts)).ok).toBe(true);
      } finally {
        spy.mockRestore();
      }
    });
  });
});

describe('tcpCheck', () => {
  it('is up when the handshake completes', async () => {
    expect(await tcpCheck('127.0.0.1', target.port, { timeoutMs: 2000, allowPrivate: true })).toMatchObject({ ok: true, error: null });
  });

  it('is down when the port is closed', async () => {
    const port = await closedPort();
    expect(await tcpCheck('127.0.0.1', port, { timeoutMs: 2000, allowPrivate: true })).toMatchObject({ ok: false, error: 'Connection refused' });
  });

  it('refuses private addresses and rebinding names by default', async () => {
    expect(await tcpCheck('127.0.0.1', target.port, { timeoutMs: 2000, allowPrivate: false })).toMatchObject({ ok: false });
    const spy = fakeDns({ 'rebind.example': ['10.0.0.5'] });
    try {
      expect(await tcpCheck('rebind.example', 22, { timeoutMs: 2000, allowPrivate: false })).toMatchObject({
        ok: false,
        error: expect.stringContaining('private or reserved'),
      });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('recordResult: the monitor state machine', () => {
  let db: Db;
  let id: string;
  beforeEach(async () => {
    db = await openPglite();
    await migrate(db);
    id = await insertMonitor(db, await insertUser(db), { interval: 60 });
  });
  afterEach(() => db.close());

  const ok = { ok: true, latencyMs: 20, statusCode: 200, error: null };
  const bad = { ok: false, latencyMs: null, statusCode: 500, error: 'Expected 2xx or 3xx, got 500' };
  const state = async () =>
    (await db.query<{ status: string; consecutive_failures: number; soon: boolean }>(
      "select status, consecutive_failures, next_check_at <= now() + interval '15 seconds' as soon from monitors where id = $1",
      [id],
    ))[0]!;
  const incidents = () => db.query<{ resolved: boolean }>('select resolved_at is not null as resolved from incidents where monitor_id = $1 order by id', [id]);

  it('goes up on the first success and schedules a full interval ahead', async () => {
    await recordResult(db, id, ok, 2);
    expect(await state()).toEqual({ status: 'up', consecutive_failures: 0, soon: false });
  });

  it('needs the threshold of consecutive failures before declaring an outage', async () => {
    await recordResult(db, id, ok, 3);
    await recordResult(db, id, bad, 3);
    expect(await state()).toMatchObject({ status: 'up', consecutive_failures: 1, soon: true }); // retries quickly
    await recordResult(db, id, bad, 3);
    expect(await state()).toMatchObject({ status: 'up', consecutive_failures: 2 });
    expect(await incidents()).toHaveLength(0);

    await recordResult(db, id, bad, 3);
    expect(await state()).toMatchObject({ status: 'down', consecutive_failures: 3, soon: false });
    expect(await incidents()).toEqual([{ resolved: false }]);
  });

  it('a success in the middle resets the count', async () => {
    await recordResult(db, id, bad, 2);
    await recordResult(db, id, ok, 2);
    await recordResult(db, id, bad, 2);
    expect(await state()).toMatchObject({ status: 'up', consecutive_failures: 1 });
  });

  it('opens one incident per outage and closes it on recovery', async () => {
    for (let i = 0; i < 5; i++) await recordResult(db, id, bad, 2);
    expect(await incidents()).toEqual([{ resolved: false }]); // five failures, still one incident

    await recordResult(db, id, ok, 2);
    expect(await incidents()).toEqual([{ resolved: true }]);
    expect(await state()).toMatchObject({ status: 'up', consecutive_failures: 0 });

    await recordResult(db, id, bad, 2);
    await recordResult(db, id, bad, 2);
    expect(await incidents()).toEqual([{ resolved: true }, { resolved: false }]); // a new outage is a new incident
  });

  it('never retries slower than the monitor interval', async () => {
    const fast = await insertMonitor(db, await insertUser(db), { interval: 2 });
    await recordResult(db, fast, bad, 3);
    const [row] = await db.query<{ seconds: number }>('select extract(epoch from next_check_at - now())::float8 as seconds from monitors where id = $1', [fast]);
    expect(row!.seconds).toBeLessThanOrEqual(2);
    expect(RETRY_SECONDS).toBeGreaterThan(2);
  });

  it('records every check, and ignores a monitor deleted mid-check', async () => {
    await recordResult(db, id, ok, 2);
    await recordResult(db, id, bad, 2);
    expect(await db.query('select 1 from checks where monitor_id = $1', [id])).toHaveLength(2);

    await db.query('delete from monitors where id = $1', [id]);
    expect(await recordResult(db, id, ok, 2)).toBeNull();
  });
});
