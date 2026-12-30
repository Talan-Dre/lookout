import type { CheckRecord, Incident, Monitor, MonitorKind, MonitorStatus } from '../shared/types.js';
import type { Queryable } from './db/index.js';

/** How many recent outcomes the heartbeat strip shows. */
export const RECENT_CHECKS = 40;

export interface MonitorRow {
  id: string;
  name: string;
  kind: MonitorKind;
  target: string;
  interval_seconds: number;
  timeout_ms: number;
  expected_status: number | null;
  paused: boolean;
  is_public: boolean;
  status: MonitorStatus;
  last_checked_at: Date | null;
  last_latency_ms: number | null;
  uptime_24h: number | null;
}

// Uptime is the share of successful checks in the window. It is simple, explainable
// and cheap; checks are evenly spaced, so it tracks time-based uptime closely.
const MONITOR_SELECT = `
  select m.id, m.name, m.kind, m.target, m.interval_seconds, m.timeout_ms, m.expected_status,
         m.paused, m.is_public, m.status,
         last.checked_at as last_checked_at, last.latency_ms as last_latency_ms,
         (select avg(c.ok::int)::float8 from checks c
           where c.monitor_id = m.id and c.checked_at > now() - interval '24 hours') as uptime_24h
    from monitors m
    left join lateral (
      select c.checked_at, c.latency_ms from checks c
       where c.monitor_id = m.id order by c.checked_at desc limit 1
    ) last on true`;

export function toMonitor(row: MonitorRow, recent: boolean[]): Monitor {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    target: row.target,
    intervalSeconds: row.interval_seconds,
    timeoutMs: row.timeout_ms,
    expectedStatus: row.expected_status,
    paused: row.paused,
    public: row.is_public,
    status: row.status,
    lastCheckedAt: row.last_checked_at ? row.last_checked_at.toISOString() : null,
    lastLatencyMs: row.last_latency_ms,
    uptime24h: row.uptime_24h,
    recent,
  };
}

/** The latest outcomes per monitor, oldest first, in one query for any number of monitors. */
export async function recentOutcomes(db: Queryable, ids: string[]): Promise<Map<string, boolean[]>> {
  const byMonitor = new Map<string, boolean[]>();
  if (ids.length === 0) return byMonitor;
  const rows = await db.query<{ monitor_id: string; ok: boolean }>(
    `select monitor_id, ok from (
        select monitor_id, ok, checked_at,
               row_number() over (partition by monitor_id order by checked_at desc) as rn
          from checks where monitor_id = any($1::uuid[])
     ) latest
      where rn <= $2
      order by monitor_id, checked_at asc`,
    [ids, RECENT_CHECKS],
  );
  for (const { monitor_id, ok } of rows) {
    const list = byMonitor.get(monitor_id) ?? [];
    list.push(ok);
    byMonitor.set(monitor_id, list);
  }
  return byMonitor;
}

/** A user's monitors, or just one of them when `monitorId` is given. */
export async function fetchMonitors(db: Queryable, userId: string, monitorId?: string): Promise<Monitor[]> {
  const params: unknown[] = [userId];
  let filter = '';
  if (monitorId) {
    params.push(monitorId);
    filter = ' and m.id = $2';
  }
  const rows = await db.query<MonitorRow>(
    `${MONITOR_SELECT} where m.user_id = $1${filter} order by m.created_at, m.id`,
    params,
  );
  const recent = await recentOutcomes(db, rows.map((r) => r.id));
  return rows.map((row) => toMonitor(row, recent.get(row.id) ?? []));
}

export interface IncidentRow {
  id: number;
  monitor_id: string;
  monitor_name: string;
  started_at: Date;
  resolved_at: Date | null;
  reason: string | null;
}

export const INCIDENT_SELECT = `
  select i.id::int as id, i.monitor_id, m.name as monitor_name, i.started_at, i.resolved_at, i.reason
    from incidents i join monitors m on m.id = i.monitor_id`;

export function toIncident(row: IncidentRow): Incident {
  return {
    id: row.id,
    monitorId: row.monitor_id,
    monitorName: row.monitor_name,
    startedAt: row.started_at.toISOString(),
    resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
    reason: row.reason,
  };
}

export interface CheckRow {
  checked_at: Date;
  ok: boolean;
  latency_ms: number | null;
  status_code: number | null;
  error: string | null;
}

export function toCheck(row: CheckRow): CheckRecord {
  return {
    checkedAt: row.checked_at.toISOString(),
    ok: row.ok,
    latencyMs: row.latency_ms,
    statusCode: row.status_code,
    error: row.error,
  };
}

export const ratio = (ok: number, total: number): number | null => (total === 0 ? null : ok / total);
