import type { FastifyInstance } from 'fastify';
import type { PublicConfig, PublicStatus } from '../../shared/types.js';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { INCIDENT_SELECT, recentOutcomes, toIncident, type IncidentRow } from '../dto.js';
import { HttpError } from '../errors.js';

export function statusRoutes(app: FastifyInstance, { db, config }: { db: Db; config: Config }): void {
  app.get('/api/health', async (_request, reply) => {
    try {
      await db.query('select 1');
      return { ok: true };
    } catch {
      return reply.status(503).send({ ok: false });
    }
  });

  // The limits the sign-up and monitor forms need, so the UI never offers what the server would refuse.
  app.get('/api/config', async (): Promise<PublicConfig> => ({
    minIntervalSeconds: config.minIntervalSeconds,
    maxMonitorsPerUser: config.maxMonitorsPerUser,
    allowRegistration: config.allowRegistration,
  }));

  // Public and unauthenticated. It exposes names, state and uptime and nothing else:
  // never the target, which may be an internal hostname or carry a secret in its path.
  app.get('/api/status/:slug', async (request, reply): Promise<PublicStatus> => {
    const { slug } = request.params as { slug: string };
    const notFound = new HttpError(404, 'not_found', 'Status page not found');
    if (!/^[a-z0-9]{6,32}$/.test(slug)) throw notFound;

    const users = await db.query<{ id: string }>('select id from users where status_slug = $1', [slug]);
    const user = users[0];
    if (!user) throw notFound;

    const monitors = await db.query<{
      id: string; name: string; kind: 'http' | 'tcp'; status: 'pending' | 'up' | 'down';
      uptime_24h: number | null; uptime_30d: number | null;
    }>(
      `select m.id, m.name, m.kind, m.status,
              (select avg(c.ok::int)::float8 from checks c
                where c.monitor_id = m.id and c.checked_at > now() - interval '24 hours') as uptime_24h,
              (select avg(c.ok::int)::float8 from checks c
                where c.monitor_id = m.id and c.checked_at > now() - interval '30 days') as uptime_30d
         from monitors m
        where m.user_id = $1 and m.is_public and not m.paused
        order by m.created_at, m.id`,
      [user.id],
    );
    const recent = await recentOutcomes(db, monitors.map((m) => m.id));
    const incidents = await db.query<IncidentRow>(
      `${INCIDENT_SELECT}
        where m.user_id = $1 and m.is_public and not m.paused
        order by i.started_at desc limit 10`,
      [user.id],
    );

    reply.header('cache-control', 'public, max-age=15');
    return {
      monitors: monitors.map((m) => ({
        name: m.name,
        kind: m.kind,
        status: m.status,
        uptime24h: m.uptime_24h,
        uptime30d: m.uptime_30d,
        recent: recent.get(m.id) ?? [],
      })),
      incidents: incidents.map(toIncident),
    };
  });
}
