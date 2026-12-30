// Response shapes shared by the API and the React app. Imported with `import type`
// on both sides, so there is nothing to keep in sync by hand.

export type MonitorKind = 'http' | 'tcp';
export type MonitorStatus = 'pending' | 'up' | 'down';

export interface User {
  id: string;
  email: string;
  statusSlug: string;
}

export interface Monitor {
  id: string;
  name: string;
  kind: MonitorKind;
  target: string;
  intervalSeconds: number;
  timeoutMs: number;
  expectedStatus: number | null;
  paused: boolean;
  public: boolean;
  status: MonitorStatus;
  lastCheckedAt: string | null;
  lastLatencyMs: number | null;
  /** Share of successful checks in the last 24 hours, 0 to 1. Null before the first check. */
  uptime24h: number | null;
  /** Outcomes of the most recent checks, oldest first. */
  recent: boolean[];
}

export interface CheckRecord {
  checkedAt: string;
  ok: boolean;
  latencyMs: number | null;
  statusCode: number | null;
  error: string | null;
}

export interface Incident {
  id: number;
  monitorId: string;
  monitorName: string;
  startedAt: string;
  resolvedAt: string | null;
  reason: string | null;
}

export interface MonitorDetail extends Monitor {
  uptime7d: number | null;
  uptime30d: number | null;
  avgLatencyMs24h: number | null;
  /** Newest first. */
  checks: CheckRecord[];
  incidents: Incident[];
}

/** What the public status page may show. Never includes the target. */
export interface PublicMonitor {
  name: string;
  kind: MonitorKind;
  status: MonitorStatus;
  uptime24h: number | null;
  uptime30d: number | null;
  recent: boolean[];
}

export interface PublicStatus {
  monitors: PublicMonitor[];
  incidents: Incident[];
}

/** Server limits the forms need. Contains nothing secret. */
export interface PublicConfig {
  minIntervalSeconds: number;
  maxMonitorsPerUser: number;
  allowRegistration: boolean;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}
