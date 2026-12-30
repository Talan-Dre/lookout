import type { FastifyRequest } from 'fastify';
import type { SessionUser } from './auth/sessions.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function requireUser(request: FastifyRequest): SessionUser {
  if (!request.user) throw new HttpError(401, 'unauthenticated', 'Sign in to continue');
  return request.user;
}
