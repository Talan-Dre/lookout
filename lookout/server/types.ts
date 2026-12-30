import type { SessionUser } from './auth/sessions.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the onRequest hook when a valid session cookie is present. */
    user: SessionUser | null;
  }
}
