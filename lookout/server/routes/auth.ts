import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '../auth/passwords.js';
import { SESSION_COOKIE, createSession, deleteSession } from '../auth/sessions.js';
import type { Config } from '../config.js';
import { isUniqueViolation, type Db } from '../db/index.js';
import { HttpError, requireUser } from '../errors.js';
import type { User } from '../../shared/types.js';

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(254),
  password: z.string().min(10, 'Use at least 10 characters').max(200, 'Use at most 200 characters'),
});
const loginSchema = z.object({
  email: z.string().trim().toLowerCase().max(254),
  password: z.string().min(1).max(200),
});

export function authRoutes(app: FastifyInstance, { db, config }: { db: Db; config: Config }): void {
  const setSessionCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true, // not readable from JavaScript, so an XSS bug cannot steal it
      sameSite: 'lax', // not sent on cross-site POSTs, which is the CSRF defence (ADR 0004)
      secure: config.cookieSecure,
      maxAge: config.sessionDays * 24 * 60 * 60,
    });

  app.post(
    '/api/auth/register',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply): Promise<User> => {
      if (!config.allowRegistration) throw new HttpError(403, 'registration_closed', 'Registration is closed on this server');
      const { email, password } = registerSchema.parse(request.body);

      const taken = await db.query('select 1 from users where email = $1', [email]);
      if (taken.length > 0) throw new HttpError(409, 'email_taken', 'That email already has an account');

      let created: { id: string; status_slug: string } | undefined;
      try {
        const rows = await db.query<{ id: string; status_slug: string }>(
          'insert into users (email, password_hash, status_slug) values ($1, $2, $3) returning id, status_slug',
          [email, await hashPassword(password), randomBytes(6).toString('hex')],
        );
        created = rows[0];
      } catch (error) {
        // Two sign-ups for the same email racing past the check above.
        if (isUniqueViolation(error)) throw new HttpError(409, 'email_taken', 'That email already has an account');
        throw error;
      }
      if (!created) throw new Error('Insert returned no row');

      setSessionCookie(reply, await createSession(db, created.id, config.sessionDays));
      reply.status(201);
      return { id: created.id, email, statusSlug: created.status_slug };
    },
  );

  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply): Promise<User> => {
      const { email, password } = loginSchema.parse(request.body);
      const rows = await db.query<{ id: string; email: string; password_hash: string; status_slug: string }>(
        'select id, email, password_hash, status_slug from users where email = $1',
        [email],
      );
      const user = rows[0];
      const valid = user ? await verifyPassword(password, user.password_hash) : await verifyAgainstDummy(password);
      // One message for both cases, so the form cannot be used to discover who has an account.
      if (!user || !valid) throw new HttpError(401, 'invalid_credentials', 'Email or password is incorrect');

      setSessionCookie(reply, await createSession(db, user.id, config.sessionDays));
      return { id: user.id, email: user.email, statusSlug: user.status_slug };
    },
  );

  app.post('/api/auth/logout', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) await deleteSession(db, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return reply.status(204).send();
  });

  app.get('/api/auth/me', async (request): Promise<User> => requireUser(request));
}
