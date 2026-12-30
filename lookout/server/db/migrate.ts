import { readdirSync, readFileSync } from 'node:fs';
import type { Db } from './index.js';

// Arbitrary constant. Two instances booting together queue on this lock instead of racing.
const MIGRATION_LOCK = 727_274;

/**
 * Applies every `migrations/*.sql` file that has not run yet, in name order,
 * inside one transaction: either all pending migrations apply or none do.
 * Returns the names it applied.
 */
export async function migrate(
  db: Db,
  dir: URL = new URL('./migrations/', import.meta.url),
): Promise<string[]> {
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  return db.transaction(async (tx) => {
    await tx.query('select pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await tx.exec(
      'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
    );
    const done = new Set((await tx.query<{ name: string }>('select name from schema_migrations')).map((r) => r.name));

    const applied: string[] = [];
    for (const file of files) {
      if (done.has(file)) continue;
      await tx.exec(readFileSync(new URL(file, dir), 'utf8'));
      await tx.query('insert into schema_migrations (name) values ($1)', [file]);
      applied.push(file);
    }
    return applied;
  });
}
