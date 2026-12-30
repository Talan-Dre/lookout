import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isUniqueViolation, openPglite, type Db } from '../server/db/index.js';
import { migrate } from '../server/db/migrate.js';
import { insertMonitor, insertUser } from './helpers.js';

let db: Db;
beforeEach(async () => {
  db = await openPglite();
});
afterEach(() => db.close());

describe('migrate', () => {
  it('applies each migration once', async () => {
    expect(await migrate(db)).toEqual(['001_init.sql']);
    expect(await migrate(db)).toEqual([]);
    expect(await db.query('select name from schema_migrations')).toHaveLength(1);
  });

  it('is safe when two instances start at once', async () => {
    const results = await Promise.all([migrate(db), migrate(db)]);
    expect(results.flat()).toEqual(['001_init.sql']);
  });

  it('rolls back completely when a migration fails', async () => {
    const dir = new URL(`file://${process.cwd()}/tests/fixtures/broken-migrations/`);
    await expect(migrate(db, dir)).rejects.toThrow();
    const tables = await db.query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = 'public'");
    expect(tables.map((r) => r.table_name)).not.toContain('half_done');
  });
});

describe('schema guarantees', () => {
  beforeEach(async () => {
    await migrate(db);
  });

  it('allows at most one open incident per monitor, enforced by the database', async () => {
    const monitor = await insertMonitor(db, await insertUser(db));
    await db.query('insert into incidents (monitor_id, started_at) values ($1, now())', [monitor]);
    const duplicate = db.query('insert into incidents (monitor_id, started_at) values ($1, now())', [monitor]);
    await expect(duplicate).rejects.toSatisfy(isUniqueViolation);

    await db.query('update incidents set resolved_at = now()');
    await db.query('insert into incidents (monitor_id, started_at) values ($1, now())', [monitor]); // allowed again
  });

  it('rejects impossible values', async () => {
    const user = await insertUser(db);
    await expect(insertMonitor(db, user, { kind: 'udp' })).rejects.toMatchObject({ code: '23514' });
    await expect(insertMonitor(db, user, { interval: 0 })).rejects.toMatchObject({ code: '23514' });
    await expect(insertMonitor(db, user, { timeoutMs: 10 })).rejects.toMatchObject({ code: '23514' });
  });

  it('cascades from user to everything they own', async () => {
    const user = await insertUser(db);
    const monitor = await insertMonitor(db, user);
    await db.query('insert into checks (monitor_id, ok) values ($1, true)', [monitor]);
    await db.query("insert into sessions (token_hash, user_id, expires_at) values ('t', $1, now() + interval '1 day')", [user]);

    await db.query('delete from users where id = $1', [user]);
    for (const table of ['monitors', 'checks', 'sessions']) {
      expect(await db.query(`select 1 from ${table}`)).toHaveLength(0);
    }
  });
});
