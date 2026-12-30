import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createScheduler } from '../server/checks/scheduler.js';
import { openPglite, type Db } from '../server/db/index.js';
import { migrate } from '../server/db/migrate.js';
import { insertMonitor, insertUser, silentLog, startTarget, testConfig, waitFor, sleep, type Target } from './helpers.js';

let db: Db;
let target: Target;
let userId: string;

beforeAll(async () => {
  target = await startTarget();
});
afterAll(() => target.close());
beforeEach(async () => {
  db = await openPglite();
  await migrate(db);
  userId = await insertUser(db);
  target.setStatus(200);
});
afterEach(() => db.close());

const make = (overrides = {}) => createScheduler({ db, config: testConfig(overrides), log: silentLog });
const count = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).length;

describe('tick', () => {
  it('checks what is due, records it and schedules the next check', async () => {
    const id = await insertMonitor(db, userId, { target: target.url, interval: 60 });
    expect(await make().tick()).toBe(1);

    const [row] = await db.query<{ status: string; later: boolean }>(
      "select status, next_check_at > now() + interval '50 seconds' as later from monitors where id = $1",
      [id],
    );
    expect(row).toEqual({ status: 'up', later: true });
    expect(await count('select 1 from checks where monitor_id = $1 and ok', [id])).toBe(1);
  });

  it('does not check a monitor again before it is due', async () => {
    await insertMonitor(db, userId, { target: target.url, interval: 60 });
    const scheduler = make();
    expect(await scheduler.tick()).toBe(1);
    expect(await scheduler.tick()).toBe(0);
    expect(await count('select 1 from checks')).toBe(1);
  });

  it('skips paused monitors', async () => {
    await insertMonitor(db, userId, { target: target.url, paused: true });
    expect(await make().tick()).toBe(0);
    expect(await count('select 1 from checks')).toBe(0);
  });

  it('lets two workers run at once without ever checking the same monitor twice', async () => {
    for (let i = 0; i < 6; i++) await insertMonitor(db, userId, { target: target.url });
    const a = make();
    const b = make();
    const claimed = await Promise.all([a.tick(), b.tick(), a.tick(), b.tick()]);
    expect(claimed.reduce((sum, n) => sum + n, 0)).toBe(6);
    expect(await count('select 1 from checks')).toBe(6);
    expect(target.hits()).toBeGreaterThanOrEqual(6);
  });

  it('holds a lease on claimed monitors so a crashed worker is retried later, not lost', async () => {
    const id = await insertMonitor(db, userId, { target: target.url });
    // Claim without recording a result, as if the worker died mid-check.
    const claimed = await db.query(
      `update monitors set next_check_at = now() + interval '2 minutes'
        where id in (select id from monitors where next_check_at <= now() for update skip locked) returning id`,
    );
    expect(claimed).toHaveLength(1);
    expect(await make().tick()).toBe(0); // leased: nobody else touches it

    await db.query("update monitors set next_check_at = now() - interval '1 second' where id = $1", [id]); // lease runs out
    expect(await make().tick()).toBe(1);
  });

  it('survives a monitor with a corrupt target and keeps checking the others', async () => {
    const bad = await insertMonitor(db, userId, { target: 'not a url' });
    const good = await insertMonitor(db, userId, { target: target.url });
    expect(await make().tick()).toBe(2);

    const [broken] = await db.query<{ error: string }>('select error from checks where monitor_id = $1', [bad]);
    expect(broken!.error).toContain('full URL');
    expect(await count('select 1 from checks where monitor_id = $1 and ok', [good])).toBe(1);
  });
});

describe('an outage, end to end', () => {
  it('goes pending, up, then down with an incident, then recovers', async () => {
    const id = await insertMonitor(db, userId, { target: target.url, interval: 60 });
    const scheduler = make({ failureThreshold: 2 });
    const due = () => db.query('update monitors set next_check_at = now() where id = $1', [id]);
    const state = async () => (await db.query<{ status: string }>('select status from monitors where id = $1', [id]))[0]!.status;
    const openIncidents = () => count('select 1 from incidents where monitor_id = $1 and resolved_at is null', [id]);

    expect(await state()).toBe('pending');
    await scheduler.tick();
    expect(await state()).toBe('up');

    target.setStatus(503);
    await due();
    await scheduler.tick();
    expect(await state()).toBe('up'); // first failure: flap protection
    await due();
    await scheduler.tick();
    expect(await state()).toBe('down');
    expect(await openIncidents()).toBe(1);

    target.setStatus(200);
    await due();
    await scheduler.tick();
    expect(await state()).toBe('up');
    expect(await openIncidents()).toBe(0);
    expect(await count('select 1 from incidents where monitor_id = $1', [id])).toBe(1);
  });
});

describe('loop and housekeeping', () => {
  it('polls on its own, picks up monitors created later, and stops cleanly', async () => {
    const scheduler = make({ schedulerIntervalMs: 50 });
    scheduler.start();

    const id = await insertMonitor(db, userId, { target: target.url });
    await waitFor(async () => (await count('select 1 from checks where monitor_id = $1', [id])) > 0);

    await scheduler.stop();
    const settled = await count('select 1 from checks');
    await db.query('update monitors set next_check_at = now()'); // due again, but nobody is polling
    await sleep(300);
    expect(await count('select 1 from checks')).toBe(settled);
  });

  it('deletes checks past retention and expired sessions, and nothing else', async () => {
    const id = await insertMonitor(db, userId, { target: target.url });
    await db.query(
      `insert into checks (monitor_id, ok, checked_at) values
         ($1, true, now() - interval '40 days'), ($1, true, now() - interval '5 days'), ($1, true, now())`,
      [id],
    );
    await db.query(
      `insert into sessions (token_hash, user_id, expires_at) values
         ('old', $1, now() - interval '1 day'), ('fresh', $1, now() + interval '1 day')`,
      [userId],
    );

    await make({ retentionDays: 30 }).housekeeping();
    expect(await count('select 1 from checks')).toBe(2);
    expect((await db.query<{ token_hash: string }>('select token_hash from sessions')).map((s) => s.token_hash)).toEqual(['fresh']);
  });
});
