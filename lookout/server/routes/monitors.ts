import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CheckRecord, Monitor, MonitorDetail, MonitorKind } from '../../shared/types.js';
import { hostProblem } from '../checks/guard.js';
import { recordResult, runCheck } from '../checks/runner.js';
import { parseTarget } from '../checks/target.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import {
  INCIDENT_SELECT,
  fetchMonitors,
  ratio,
  toCheck,
  toIncident,
  type CheckRow,
  type IncidentRow,
} from '../dto.js';
import { HttpError, requireUser } from '../errors.js';

const MAX_INTERVAL_SECONDS = 3600;

const fields = {
  name: z.string().trim().min(1, 'Give the monitor a name').max(80, 'Use at most 80 characters'),
  target: z.string().trim().min(1, 'Enter a target').max(2048),
  intervalSeconds: z.number().int('The interval must be a whole number of seconds'),
  timeoutMs: z.number().int().min(500, 'The timeout must be at least 500 ms').max(30_000, 'The timeout must be at most 30000 ms'),
  expectedStatus: z.number().int().min(100).max(599).nullable(),
  public: z.boolean(),
};

const createSchema = z.object({
  kind: z.enum(['http', 'tcp']),
  name: fields.name,
  target: fields.target,
  intervalSeconds: fields.intervalSeconds,
  timeoutMs: fields.timeoutMs.default(5000),
  expectedStatus: fields.expectedStatus.default(null),
  public: fields.public.default(false),
});

const updateSchema = z
  .object({ ...fields, paused: z.boolean() })
  .partial()
  .strict();

const idSchema = z.object({ id: z.uuid() });

const notFound = () => new HttpError(404, 'not_found', 'Monitor not found');

function monitorId(request: FastifyRequest): string {
  const parsed = idSchema.safeParse(request.params);
  if (!parsed.success) throw notFound();
  return parsed.data.id;
}

export function monitorRoutes(app: FastifyInstance, { db, config }: { db: Db; config: Config }): void {
  function assertInterval(seconds: number): void {
    if (seconds < config.minIntervalSeconds || seconds > MAX_INTERVAL_SECONDS) {
      throw new HttpError(
        400,
        'validation_error',
        `The interval must be between ${config.minIntervalSeconds} and ${MAX_INTERVAL_SECONDS} seconds`,
      );
    }
  }

  /** Friendly early rejection. The connect-time guard is what actually enforces the rule. */
  function assertTarget(kind: MonitorKind, target: string): void {
    const parsed = parseTarget(kind, target);
    if (!parsed.ok) throw new HttpError(400, 'invalid_target', parsed.message);
    const problem = hostProblem(parsed.target.kind === 'http' ? parsed.target.host : parsed.target.host, config.allowPrivateTargets);
    if (problem) throw new HttpError(400, 'invalid_target', problem);
  }

  async function ownMonitor(userId: string, id: string): Promise<Monitor> {
    const [monitor] = await fetchMonitors(db, userId, id);
    if (!monitor) throw notFound();
    return monitor;
  }

  app.get('/api/monitors', async (request): Promise<Monitor[]> => {
    const user = requireUser(request);
    return fetchMonitors(db, user.id);
  });

  app.post('/api/monitors', async (request, reply): Promise<Monitor> => {
    const user = requireUser(request);
    const body = createSchema.parse(request.body);
    assertInterval(body.intervalSeconds);
    assertTarget(body.kind, body.target);

    const [{ count } = { count: 0 }] = await db.query<{ count: number }>(
      'select count(*)::int as count from monitors where user_id = $1',
      [user.id],
    );
    if (count >= config.maxMonitorsPerUser) {
      throw new HttpError(409, 'monitor_limit', `You can have up to ${config.maxMonitorsPerUser} monitors`);
    }

    const rows = await db.query<{ id: string }>(
      `insert into monitors (user_id, name, kind, target, interval_seconds, timeout_ms, expected_status, is_public)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [user.id, body.name, body.kind, body.target, body.intervalSeconds, body.timeoutMs, body.expectedStatus, body.public],
    );
    reply.status(201);
    return ownMonitor(user.id, rows[0]!.id);
  });

  app.get('/api/monitors/:id', async (request): Promise<MonitorDetail> => {
    const user = requireUser(request);
    const id = monitorId(request);
    const monitor = await ownMonitor(user.id, id);

    const [stats] = await db.query<{
      n24: number; ok24: number; n7: number; ok7: number; n30: number; ok30: number; avg24: number | null;
    }>(
      `select
         count(*) filter (where checked_at > now() - interval '24 hours')::int as n24,
         count(*) filter (where ok and checked_at > now() - interval '24 hours')::int as ok24,
         count(*) filter (where checked_at > now() - interval '7 days')::int as n7,
         count(*) filter (where ok and checked_at > now() - interval '7 days')::int as ok7,
         count(*)::int as n30,
         count(*) filter (where ok)::int as ok30,
         (avg(latency_ms) filter (where ok and checked_at > now() - interval '24 hours'))::float8 as avg24
       from checks where monitor_id = $1 and checked_at > now() - interval '30 days'`,
      [id],
    );
    const checks = await db.query<CheckRow>(
      'select checked_at, ok, latency_ms, status_code, error from checks where monitor_id = $1 order by checked_at desc limit 100',
      [id],
    );
    const incidents = await db.query<IncidentRow>(
      `${INCIDENT_SELECT} where i.monitor_id = $1 order by i.started_at desc limit 20`,
      [id],
    );

    return {
      ...monitor,
      uptime7d: stats ? ratio(stats.ok7, stats.n7) : null,
      uptime30d: stats ? ratio(stats.ok30, stats.n30) : null,
      avgLatencyMs24h: stats?.avg24 == null ? null : Math.round(stats.avg24),
      checks: checks.map(toCheck),
      incidents: incidents.map(toIncident),
    };
  });

  app.patch('/api/monitors/:id', async (request): Promise<Monitor> => {
    const user = requireUser(request);
    const id = monitorId(request);
    const body = updateSchema.parse(request.body);
    if (Object.keys(body).length === 0) throw new HttpError(400, 'validation_error', 'Nothing to update');

    const current = await ownMonitor(user.id, id);
    if (body.intervalSeconds !== undefined) assertInterval(body.intervalSeconds);
    if (body.target !== undefined) assertTarget(current.kind, body.target);

    const columns = {
      name: 'name',
      target: 'target',
      intervalSeconds: 'interval_seconds',
      timeoutMs: 'timeout_ms',
      expectedStatus: 'expected_status',
      public: 'is_public',
      paused: 'paused',
    } as const;
    const params: unknown[] = [id, user.id];
    const sets: string[] = [];
    for (const [key, column] of Object.entries(columns)) {
      const value = (body as Record<string, unknown>)[key];
      if (value === undefined) continue;
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    }

    const targetChanged = body.target !== undefined && body.target !== current.target;
    if (targetChanged) {
      // A different target is a different thing: start from a clean slate.
      sets.push("status = 'pending'", 'consecutive_failures = 0', 'next_check_at = now()');
    } else if (body.intervalSeconds !== undefined || (body.paused === false && current.paused)) {
      sets.push('next_check_at = now()');
    }

    await db.transaction(async (tx) => {
      await tx.query(`update monitors set ${sets.join(', ')} where id = $1 and user_id = $2`, params);
      if (targetChanged) {
        await tx.query('update incidents set resolved_at = now() where monitor_id = $1 and resolved_at is null', [id]);
      }
    });
    return ownMonitor(user.id, id);
  });

  app.delete('/api/monitors/:id', async (request, reply) => {
    const user = requireUser(request);
    const rows = await db.query('delete from monitors where id = $1 and user_id = $2 returning id', [
      monitorId(request),
      user.id,
    ]);
    if (rows.length === 0) throw notFound();
    return reply.status(204).send();
  });

  // Runs a check right now. Rate limited per user, because it makes the server send traffic.
  app.post(
    '/api/monitors/:id/check',
    {
      config: {
        rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (request: FastifyRequest) => request.user?.id ?? request.ip },
      },
    },
    async (request): Promise<{ monitor: Monitor; check: CheckRecord }> => {
      const user = requireUser(request);
      const id = monitorId(request);
      const monitor = await ownMonitor(user.id, id);

      const result = await runCheck(
        { id, kind: monitor.kind, target: monitor.target, timeoutMs: monitor.timeoutMs, expectedStatus: monitor.expectedStatus },
        config.allowPrivateTargets,
      );
      await recordResult(db, id, result, config.failureThreshold);

      return {
        monitor: await ownMonitor(user.id, id),
        check: { checkedAt: new Date().toISOString(), ...result },
      };
    },
  );
}
