import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../server/app.js';
import { createScheduler } from '../server/checks/scheduler.js';
import { isUniqueViolation, openPostgres, type Db } from '../server/db/index.js';
import { migrate } from '../server/db/migrate.js';
import { Client, httpMonitor, insertMonitor, insertUser, silentLog, signUp, startTarget, testConfig, type Target } from './helpers.js';

/**
 * The production driver (`pg`) against a real Postgres server.
 *
 * Skipped unless TEST_DATABASE_URL is set (CI sets it from a Postgres service container; locally, point it at any
 * disposable server). The tests run inside a throwaway schema that is dropped afterwards, so they never touch
 * other data on that server. Everything else in the suite runs on PGlite; this file is what proves the two agree.
 */
const external = process.env.TEST_DATABASE_URL;
let db: Db;
let target: Target;
let teardown: () => Promise<void>;

beforeAll(async () => {
  if (!external) return;
  target = await startTarget();
  const schema = `lookout_test_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: external, max: 1 });
  await admin.query(`create schema ${schema}`);
  const url = new URL(external);
  url.searchParams.set('options', `-c search_path=${schema}`);
  db = openPostgres(url.toString(), 10);
  teardown = async () => {
    await db.close();
    await admin.query(`drop schema ${schema} cascade`);
    await admin.end();
  };
  await migrate(db);
});

afterAll(async () => {
  if (!external) return;
  await target.close();
  await teardown();
});

describe.skipIf(!external)('pg driver', () => {
  it('applies migrations once', async () => {
    expect(await migrate(db)).toEqual([]);
  });

  it('returns the same shapes as PGlite: uuid strings, Date timestamps, numeric aggregates', async () => {
    const user = await insertUser(db);
    const id = await insertMonitor(db, user);
    await db.query('insert into checks (monitor_id, ok, latency_ms) values ($1, true, 10), ($1, false, null)', [id]);

    const [row] = await db.query<{ id: string; created_at: unknown; n: unknown; ratio: unknown }>(
      `select m.id, m.created_at, count(c.*)::int as n, (count(*) filter (where c.ok))::float8 / count(*) as ratio
         from monitors m join checks c on c.monitor_id = m.id where m.id = $1 group by m.id`,
      [id],
    );
    expect(row!.id).toBe(id);
    expect(row!.created_at).toBeInstanceOf(Date);
    expect(row!.n).toBe(2);
    expect(row!.ratio).toBe(0.5);
    expect(await db.query('select id from monitors where id = any($1::uuid[])', [[id]])).toHaveLength(1);
  });

  it('rolls a failed transaction back completely and surfaces the error', async () => {
    const before = (await db.query<{ n: number }>('select count(*)::int as n from users'))[0]!.n;
    await expect(
      db.transaction(async (tx) => {
        await tx.query("insert into users (email, password_hash, status_slug) values ('rolled@back.test', 'x', 'rolledback1')");
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect((await db.query<{ n: number }>('select count(*)::int as n from users'))[0]!.n).toBe(before);
  });

  it('reports unique violations with the code the app checks for', async () => {
    const monitor = await insertMonitor(db, await insertUser(db));
    await db.query('insert into incidents (monitor_id, started_at) values ($1, now())', [monitor]);
    const duplicate = db.query('insert into incidents (monitor_id, started_at) values ($1, now())', [monitor]);
    await expect(duplicate).rejects.toSatisfy(isUniqueViolation);
  });

  it('runs the whole app on it: sign up, add a monitor, check it, let the scheduler record an outage', async () => {
    const config = testConfig({ failureThreshold: 2 });
    const app = await buildApp({ db, config, webRoot: '/nonexistent' });
    await app.ready();
    const client: Client = await signUp(app);

    const created = (await client.post('/api/monitors', httpMonitor(target.url, { name: 'On pg' }))).json();
    target.setStatus(200);
    const checked = (await client.post(`/api/monitors/${created.id}/check`)).json();
    expect(checked.monitor.status).toBe('up');
    expect(checked.check.ok).toBe(true);

    const scheduler = createScheduler({ db, config, log: silentLog });
    target.setStatus(500);
    for (let i = 0; i < 2; i++) {
      await db.query('update monitors set next_check_at = now() where id = $1', [created.id]);
      await scheduler.tick();
    }
    const detail = (await client.get(`/api/monitors/${created.id}`)).json();
    expect(detail.status).toBe('down');
    expect(detail.incidents).toHaveLength(1);
    expect(detail.uptime30d).toBeCloseTo(1 / 3);
    target.setStatus(200);
    await app.close();
  });

  it('never double-claims a due monitor when several workers tick at once', async () => {
    // Three workers on a pool of ten connections: this is where `for update skip locked` earns its keep.
    const user = await insertUser(db);
    const ids = await Promise.all(Array.from({ length: 8 }, () => insertMonitor(db, user, { target: target.url })));
    const config = testConfig();
    const workers = [createScheduler({ db, config, log: silentLog }), createScheduler({ db, config, log: silentLog }), createScheduler({ db, config, log: silentLog })];
    const claimed = await Promise.all(workers.map((w) => w.tick()));
    expect(claimed.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(8);
    const rows = await db.query<{ monitor_id: string; n: number }>(
      'select monitor_id, count(*)::int as n from checks where monitor_id = any($1::uuid[]) group by monitor_id',
      [ids],
    );
    expect(rows).toHaveLength(8);
    expect(rows.every((r) => r.n === 1)).toBe(true);
  });
});
