import { z } from 'zod';

export interface Config {
  env: 'development' | 'test' | 'production';
  port: number;
  host: string;
  /** Postgres connection string. When unset, an embedded Postgres (PGlite) is used. */
  databaseUrl: string | undefined;
  dataDir: string;
  sessionDays: number;
  allowRegistration: boolean;
  /** Lets monitors target private, loopback and link-local addresses. Off by default (see ADR 0003). */
  allowPrivateTargets: boolean;
  cookieSecure: boolean;
  trustProxy: boolean;
  rateLimit: boolean;
  minIntervalSeconds: number;
  maxMonitorsPerUser: number;
  /** Consecutive failed checks before a monitor is declared down. */
  failureThreshold: number;
  schedulerIntervalMs: number;
  retentionDays: number;
}

const flag = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value === '' ? undefined : value === 'true' || value === '1'));

const int = (fallback: number, min: number, max = 1_000_000_000) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(3000, 1, 65535),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default('./data'),
  SESSION_DAYS: int(14, 1, 90),
  ALLOW_REGISTRATION: flag,
  ALLOW_PRIVATE_TARGETS: flag,
  COOKIE_SECURE: flag,
  TRUST_PROXY: flag,
  RATE_LIMIT: flag,
  MIN_INTERVAL_SECONDS: int(30, 1, 3600),
  MAX_MONITORS_PER_USER: int(10, 1, 1000),
  FAILURE_THRESHOLD: int(2, 1, 10),
  SCHEDULER_INTERVAL_MS: int(5000, 100),
  RETENTION_DAYS: int(30, 1, 3650),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const v = parsed.data;
  return {
    env: v.NODE_ENV,
    port: v.PORT,
    host: v.HOST,
    databaseUrl: v.DATABASE_URL || undefined,
    dataDir: v.DATA_DIR,
    sessionDays: v.SESSION_DAYS,
    allowRegistration: v.ALLOW_REGISTRATION ?? true,
    allowPrivateTargets: v.ALLOW_PRIVATE_TARGETS ?? false,
    // Secure cookies need HTTPS, so default to on only in production.
    cookieSecure: v.COOKIE_SECURE ?? v.NODE_ENV === 'production',
    trustProxy: v.TRUST_PROXY ?? false,
    rateLimit: v.RATE_LIMIT ?? true,
    minIntervalSeconds: v.MIN_INTERVAL_SECONDS,
    maxMonitorsPerUser: v.MAX_MONITORS_PER_USER,
    failureThreshold: v.FAILURE_THRESHOLD,
    schedulerIntervalMs: v.SCHEDULER_INTERVAL_MS,
    retentionDays: v.RETENTION_DAYS,
  };
}
