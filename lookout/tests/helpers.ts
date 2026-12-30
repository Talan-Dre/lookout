import dns from 'node:dns';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { expect, vi } from 'vitest';
import { buildApp } from '../server/app.js';
import type { Config } from '../server/config.js';
import { openPglite, type Db, type Queryable } from '../server/db/index.js';
import { migrate } from '../server/db/migrate.js';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    env: 'test',
    port: 0,
    host: '127.0.0.1',
    databaseUrl: undefined,
    dataDir: '.',
    sessionDays: 14,
    allowRegistration: true,
    allowPrivateTargets: true, // tests monitor servers on 127.0.0.1; the guard has its own tests
    cookieSecure: false,
    trustProxy: false,
    rateLimit: false,
    minIntervalSeconds: 1,
    maxMonitorsPerUser: 10,
    failureThreshold: 2,
    schedulerIntervalMs: 100,
    retentionDays: 30,
    ...overrides,
  };
}

export const silentLog = { info: () => undefined, error: () => undefined };

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  config: Config;
  close(): Promise<void>;
}

export async function makeApp(overrides: Partial<Config> = {}): Promise<TestApp> {
  const config = testConfig(overrides);
  const db = await openPglite(); // in memory: a fresh Postgres per test file
  await migrate(db);
  const app = await buildApp({ db, config, webRoot: '/nonexistent' });
  await app.ready();
  return {
    app,
    db,
    config,
    close: async () => {
      await app.close();
      await db.close();
    },
  };
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** A tiny cookie-keeping HTTP client over Fastify's inject, so tests read like real sessions. */
export class Client {
  cookie: string | undefined;
  constructor(readonly app: FastifyInstance) {}

  async call(method: Method, url: string, payload?: object) {
    const res = await this.app.inject({
      method,
      url,
      ...(payload === undefined ? {} : { payload }),
      headers: this.cookie ? { cookie: this.cookie } : {},
    });
    const set = res.cookies.find((c) => c.name === 'lookout_sid');
    if (set) this.cookie = set.value ? `lookout_sid=${set.value}` : undefined;
    return res;
  }
  get = (url: string) => this.call('GET', url);
  post = (url: string, payload?: object) => this.call('POST', url, payload);
  patch = (url: string, payload: object) => this.call('PATCH', url, payload);
  delete = (url: string) => this.call('DELETE', url);
}

export const PASSWORD = 'a long enough password';

export async function signUp(app: FastifyInstance, email = 'ada@example.com'): Promise<Client> {
  const client = new Client(app);
  const res = await client.post('/api/auth/register', { email, password: PASSWORD });
  expect(res.statusCode).toBe(201);
  return client;
}

export const httpMonitor = (target: string, extra: object = {}) => ({
  kind: 'http',
  name: 'Site',
  target,
  intervalSeconds: 60,
  ...extra,
});

let counter = 0;
export async function insertUser(db: Queryable): Promise<string> {
  counter += 1;
  const rows = await db.query<{ id: string }>(
    "insert into users (email, password_hash, status_slug) values ($1, 'x', $2) returning id",
    [`user${counter}@example.com`, `slug${String(counter).padStart(6, '0')}`],
  );
  return rows[0]!.id;
}

export async function insertMonitor(
  db: Queryable,
  userId: string,
  o: { kind?: string; target?: string; interval?: number; timeoutMs?: number; paused?: boolean; isPublic?: boolean; name?: string } = {},
): Promise<string> {
  const rows = await db.query<{ id: string }>(
    `insert into monitors (user_id, name, kind, target, interval_seconds, timeout_ms, paused, is_public)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [userId, o.name ?? 'Monitor', o.kind ?? 'http', o.target ?? 'http://127.0.0.1:1/', o.interval ?? 60, o.timeoutMs ?? 2000, o.paused ?? false, o.isPublic ?? false],
  );
  return rows[0]!.id;
}

export interface Target {
  url: string;
  port: number;
  hits: () => number;
  setStatus(status: number, headers?: Record<string, string>): void;
  close(): Promise<void>;
}

/** A real local HTTP server whose response the test controls. */
export async function startTarget(): Promise<Target> {
  let status = 200;
  let headers: Record<string, string> = {};
  let hits = 0;
  const server = createServer((_req, res) => {
    hits += 1;
    res.writeHead(status, headers);
    res.end('ok');
  });
  await listen(server);
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    hits: () => hits,
    setStatus: (s, h = {}) => {
      status = s;
      headers = h;
    },
    close: () => shutdown(server),
  };
}

/** Accepts connections and never answers, to exercise timeouts. */
export async function startHangingTarget(): Promise<Target> {
  const server = createServer(() => undefined);
  await listen(server);
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, port, hits: () => 0, setStatus: () => undefined, close: () => shutdown(server) };
}

/** A port that was open a moment ago and now refuses connections. */
export async function closedPort(): Promise<number> {
  const server = createServer();
  await listen(server);
  const { port } = server.address() as AddressInfo;
  await shutdown(server);
  return port;
}

const listen = (server: Server) => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const shutdown = (server: Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

/** Makes chosen host names resolve to chosen addresses; everything else resolves normally. */
export function fakeDns(map: Record<string, string[]>) {
  const real = dns.lookup;
  return vi.spyOn(dns, 'lookup').mockImplementation(((host: string, options: dns.LookupOptions, callback: (...args: unknown[]) => void) => {
    const addresses = map[host];
    if (!addresses) return real(host, options, callback as never);
    const list = addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    return options?.all ? callback(null, list) : callback(null, list[0]!.address, list[0]!.family);
  }) as never);
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(condition: () => Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await sleep(25);
  }
  throw new Error('Timed out waiting for condition');
}
