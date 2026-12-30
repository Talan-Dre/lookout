import type { MonitorKind, MonitorStatus } from '../../shared/types.js';
import type { Db } from '../db/index.js';
import { httpCheck } from './http.js';
import { failure, type CheckResult } from './result.js';
import { parseTarget } from './target.js';
import { tcpCheck } from './tcp.js';

export interface CheckableMonitor {
  id: string;
  kind: MonitorKind;
  target: string;
  timeoutMs: number;
  expectedStatus: number | null;
}

/** After a failure that has not yet tripped the threshold, look again soon instead of waiting a full interval. */
export const RETRY_SECONDS = 10;

export async function runCheck(monitor: CheckableMonitor, allowPrivate: boolean): Promise<CheckResult> {
  const parsed = parseTarget(monitor.kind, monitor.target);
  if (!parsed.ok) return failure(parsed.message);
  const { target } = parsed;
  return target.kind === 'http'
    ? httpCheck(target.url, { timeoutMs: monitor.timeoutMs, expectedStatus: monitor.expectedStatus, allowPrivate })
    : tcpCheck(target.host, target.port, { timeoutMs: monitor.timeoutMs, allowPrivate });
}

/**
 * Stores a check and moves the monitor's state machine, atomically:
 *
 *   success                      -> up, failures reset, any open incident resolved
 *   failure below the threshold  -> status unchanged, retry in RETRY_SECONDS
 *   failure at the threshold     -> down, an incident opens (at most one, by index)
 *
 * One blip does not page anyone, and a real outage is still caught within
 * `threshold` checks. Returns null if the monitor was deleted mid-check.
 */
export async function recordResult(
  db: Db,
  monitorId: string,
  result: CheckResult,
  failureThreshold: number,
): Promise<{ status: MonitorStatus; consecutiveFailures: number } | null> {
  return db.transaction(async (tx) => {
    const rows = await tx.query<{ status: MonitorStatus; consecutive_failures: number; interval_seconds: number }>(
      'select status, consecutive_failures, interval_seconds from monitors where id = $1 for update',
      [monitorId],
    );
    const monitor = rows[0];
    if (!monitor) return null;

    await tx.query(
      'insert into checks (monitor_id, ok, latency_ms, status_code, error) values ($1, $2, $3, $4, $5)',
      [monitorId, result.ok, result.latencyMs, result.statusCode, result.error],
    );

    let status = monitor.status;
    let failures = monitor.consecutive_failures;
    let delaySeconds = monitor.interval_seconds;

    if (result.ok) {
      status = 'up';
      failures = 0;
      await tx.query('update incidents set resolved_at = now() where monitor_id = $1 and resolved_at is null', [monitorId]);
    } else {
      failures += 1;
      if (failures >= failureThreshold) {
        status = 'down';
        await tx.query(
          `insert into incidents (monitor_id, started_at, reason) values ($1, now(), $2)
           on conflict (monitor_id) where resolved_at is null do nothing`,
          [monitorId, result.error],
        );
      } else {
        delaySeconds = Math.min(delaySeconds, RETRY_SECONDS);
      }
    }

    await tx.query(
      `update monitors
          set status = $2, consecutive_failures = $3, next_check_at = now() + make_interval(secs => $4)
        where id = $1`,
      [monitorId, status, failures, delaySeconds],
    );
    return { status, consecutiveFailures: failures };
  });
}
