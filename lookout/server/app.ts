import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { SESSION_COOKIE, findSessionUser } from './auth/sessions.js';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import { HttpError } from './errors.js';
import { authRoutes } from './routes/auth.js';
import { monitorRoutes } from './routes/monitors.js';
import { statusRoutes } from './routes/status.js';
import './types.js';

export interface AppDeps {
  db: Db;
  config: Config;
  /** Directory holding the built React app. Defaults to ./dist/web. */
  webRoot?: string;
}

// Only our own origin may load anything. Inline styles stay allowed because React sets
// style attributes (the uptime bars); scripts get no such allowance.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export async function buildApp({ db, config, webRoot = resolve('dist', 'web') }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.env === 'test' ? false : { level: 'info' },
    trustProxy: config.trustProxy,
    bodyLimit: 64 * 1024,
  });

  await app.register(cookie);
  // preHandler, so the user is already loaded and limits can be keyed by user.
  if (config.rateLimit) await app.register(rateLimit, { global: false, hook: 'preHandler' });

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (request) => {
    if (!request.url.startsWith('/api/')) return;
    const token = request.cookies[SESSION_COOKIE];
    if (token) request.user = await findSessionUser(db, token);
  });

  app.addHook('onSend', async (_request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'same-origin');
    reply.header('content-security-policy', CSP);
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.status).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      const where = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return reply
        .status(400)
        .send({ error: { code: 'validation_error', message: `${where}${issue?.message ?? 'Invalid request'}` } });
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status < 500) {
      const code = status === 429 ? 'rate_limited' : status === 415 ? 'unsupported_media_type' : 'bad_request';
      const message = error instanceof Error ? error.message : 'Bad request';
      return reply.status(status).send({ error: { code, message } });
    }
    request.log.error(error);
    return reply.status(500).send({ error: { code: 'internal', message: 'Something went wrong on our side' } });
  });

  const deps = { db, config };
  authRoutes(app, deps);
  monitorRoutes(app, deps);
  statusRoutes(app, deps);

  const hasWeb = existsSync(join(webRoot, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webRoot,
      setHeaders: (res, path) =>
        res.header('cache-control', path.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable'),
    });
  }

  app.setNotFoundHandler((request, reply) => {
    // Client-side routes such as /status/abc123 are served the app shell and resolved in the browser.
    if (hasWeb && request.method === 'GET' && !request.url.startsWith('/api/')) {
      return reply.header('cache-control', 'no-cache').type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ error: { code: 'not_found', message: 'Not found' } });
  });

  return app;
}
