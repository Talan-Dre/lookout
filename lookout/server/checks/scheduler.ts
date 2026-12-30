import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { recordResult, runCheck, type CheckableMonitor } from './runner.js';

const BATCH = 50;
const CONCURRENCY = 10;
const HOUSEKEEPING_EVERY_MS = 60 * 60 * 1000;

interface SchedulerDeps {
  db: Db;
  config: Pick<Config, 'allowPrivateTargets' | 'failureThreshold' | 'schedulerIntervalMs' | 'retentionDays'>;
  log: Pick<FastifyBaseLogger, 'info' | 'error'>;
}

/**
 * Claim-with-lease (ADR 0002). `claimDue` pushes next_check_at two minutes out
 * in the same statement that selects the rows, using `for update skip locked`.
 * Two workers can never claim the same monitor, and if a worker dies mid-check
 * the lease simply runs out and the monitor is picked up again. A finished
 * check overwrites the lease with the real next time (see recordResult).
 */
export function createScheduler({ db, config, log }: SchedulerDeps) {
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<unknown> = Promise.resolve();
  let stopped = true;
  let lastHousekeeping = 0;

  async function claimDue(limit: number): Promise<CheckableMonitor[]> {
    const rows = await db.query<{
      id: string;
      kind: CheckableMonitor['kind'];
      target: string;
      timeout_ms: number;
      expected_status: number | null;
    }>(
      `update monitors
          set next_check_at = now() + interval '2 minutes'
        where id in (
              select id from monitors
               where not paused and next_check_at <= now()
               order by next_check_at
               limit $1
                 for update skip locked)
    returning id, kind, target, timeout_ms, expected_status`,
      [limit],
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      target: r.target,
      timeoutMs: r.timeout_ms,
      expectedStatus: r.expected_status,
    }));
  }

  /** One pass: claim what is due and check it. Returns how many monitors were checked. */
  async function tick(): Promise<number> {
    const due = await claimDue(BATCH);
    for (let i = 0; i < due.length; i += CONCURRENCY) {
      await Promise.all(
        due.slice(i, i + CONCURRENCY).map(async (monitor) => {
          try {
            const result = await runCheck(monitor, config.allowPrivateTargets);
            await recordResult(db, monitor.id, result, config.failureThreshold);
          } catch (error) {
            // The lease expires and the monitor is tried again; one bad row must not stop the rest.
            log.error({ err: error, monitorId: monitor.id }, 'could not record a check');
          }
        }),
      );
    }
    return due.length;
  }

  async function housekeeping(): Promise<void> {
    await db.query('delete from checks where checked_at < now() - make_interval(days => $1)', [config.retentionDays]);
    await db.query('delete from sessions where expires_at < now()');
  }

  function start(): void {
    stopped = false;
    const loop = async () => {
      if (stopped) return;
      running = (async () => {
        await tick();
        if (Date.now() - lastHousekeeping > HOUSEKEEPING_EVERY_MS) {
          lastHousekeeping = Date.now();
          await housekeeping();
        }
      })().catch((error) => log.error({ err: error }, 'scheduler pass failed'));
      await running;
      if (!stopped) timer = setTimeout(loop, config.schedulerIntervalMs);
    };
    void loop();
  }

  async function stop(): Promise<void> {
    stopped = true;
    clearTimeout(timer);
    await running;
  }

  return { tick, housekeeping, start, stop };
}

export type Scheduler = ReturnType<typeof createScheduler>;
