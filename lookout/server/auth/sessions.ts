import { createHash, randomBytes } from 'node:crypto';
import type { Queryable } from '../db/index.js';

export const SESSION_COOKIE = 'lookout_sid';

export interface SessionUser {
  id: string;
  email: string;
  statusSlug: string;
}

export const newToken = (): string => randomBytes(32).toString('base64url');

/** The database never sees a usable token: a leaked table cannot be replayed as logins. */
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export async function createSession(db: Queryable, userId: string, days: number): Promise<string> {
  const token = newToken();
  await db.query(
    `insert into sessions (token_hash, user_id, expires_at)
     values ($1, $2, now() + make_interval(days => $3))`,
    [hashToken(token), userId, days],
  );
  return token;
}

export async function findSessionUser(db: Queryable, token: string): Promise<SessionUser | null> {
  const rows = await db.query<{ id: string; email: string; status_slug: string }>(
    `select u.id, u.email, u.status_slug
       from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()`,
    [hashToken(token)],
  );
  const row = rows[0];
  return row ? { id: row.id, email: row.email, statusSlug: row.status_slug } : null;
}

export async function deleteSession(db: Queryable, token: string): Promise<void> {
  await db.query('delete from sessions where token_hash = $1', [hashToken(token)]);
}
