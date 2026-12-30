import type {
  ApiErrorBody,
  CheckRecord,
  Monitor,
  MonitorDetail,
  MonitorKind,
  PublicConfig,
  PublicStatus,
  User,
} from '../../shared/types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

let onUnauthorized: (() => void) | undefined;
/** Called when a signed-in request comes back 401, for example after the session expires. */
export function setUnauthorizedHandler(handler: (() => void) | undefined): void {
  onUnauthorized = handler;
}

// Endpoints where a 401 is an expected answer rather than a sign that the session ended.
const EXPECTS_401 = new Set(['/api/auth/login', '/api/auth/me']);

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network', "Can't reach the server. Check your connection and try again.");
  }

  if (res.status === 204) return undefined as T;

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    data = undefined;
  }

  if (!res.ok) {
    const error = (data as Partial<ApiErrorBody> | undefined)?.error;
    if (res.status === 401 && !EXPECTS_401.has(path)) onUnauthorized?.();
    throw new ApiError(res.status, error?.code ?? 'http_error', error?.message ?? `The request failed (${res.status})`);
  }
  return data as T;
}

export interface NewMonitor {
  kind: MonitorKind;
  name: string;
  target: string;
  intervalSeconds: number;
  expectedStatus: number | null;
  public: boolean;
}

export type MonitorPatch = Partial<Omit<NewMonitor, 'kind'> & { paused: boolean }>;

export const api = {
  config: () => request<PublicConfig>('GET', '/api/config'),
  me: () => request<User>('GET', '/api/auth/me'),
  register: (email: string, password: string) => request<User>('POST', '/api/auth/register', { email, password }),
  login: (email: string, password: string) => request<User>('POST', '/api/auth/login', { email, password }),
  logout: () => request<void>('POST', '/api/auth/logout'),

  monitors: () => request<Monitor[]>('GET', '/api/monitors'),
  monitor: (id: string) => request<MonitorDetail>('GET', `/api/monitors/${encodeURIComponent(id)}`),
  createMonitor: (input: NewMonitor) => request<Monitor>('POST', '/api/monitors', input),
  updateMonitor: (id: string, patch: MonitorPatch) =>
    request<Monitor>('PATCH', `/api/monitors/${encodeURIComponent(id)}`, patch),
  deleteMonitor: (id: string) => request<void>('DELETE', `/api/monitors/${encodeURIComponent(id)}`),
  checkNow: (id: string) =>
    request<{ check: CheckRecord; monitor: Monitor }>('POST', `/api/monitors/${encodeURIComponent(id)}/check`),

  status: (slug: string) => request<PublicStatus>('GET', `/api/status/${encodeURIComponent(slug)}`),
};
