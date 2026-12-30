# 0002. The scheduler claims work with a lease, in the database

Status: accepted

## Context

Something has to run each monitor's check on time, and it has to keep doing so
when there is more than one server process, when a process dies mid-check, and
when a monitor is paused, edited or deleted while a check is in flight.

Timers in memory (one `setInterval` per monitor) lose their schedule on restart
and double up as soon as a second instance starts. A job queue solves it but
adds a second system to run and to reason about.

## Decision

The schedule is a column: `monitors.next_check_at`, with a partial index over
monitors that are not paused. Every few seconds each process runs one statement:

```sql
update monitors set next_check_at = now() + interval '2 minutes'
 where id in (select id from monitors
               where not paused and next_check_at <= now()
               order by next_check_at limit 50
               for update skip locked)
returning ...
```

That is a claim and a lease in one step. `skip locked` means two processes
never receive the same row. Pushing `next_check_at` two minutes out is the
lease: if the process dies, the monitor simply becomes due again when the lease
runs out, and nothing is lost or stuck.

Claimed monitors run with a concurrency of 10. When a check finishes,
`recordResult` opens a transaction, locks the monitor row, stores the result,
updates the state and sets the real `next_check_at`. If the monitor was deleted
in the meantime the update finds nothing and the result is dropped.

State changes are damped so one failed request is not an outage. A monitor goes
down only after `FAILURE_THRESHOLD` consecutive failures (default 2). While it
is below the threshold it retries after 10 seconds, or sooner if its interval is
shorter. The database enforces at most one open incident per monitor with a
partial unique index, so even a race cannot open two.

Housekeeping runs hourly: it deletes checks older than `RETENTION_DAYS` and
expired sessions.

## Consequences

- Any number of instances can run. There is no leader and nothing to elect.
- A crash costs at most one lease, about two minutes, of delay for the monitors
  that process had claimed.
- Delivery is at least once. A check can run twice if a process stalls past its
  lease, which for a read-only probe is harmless.
- Timing is only as fine as the polling interval (5 seconds by default), so
  checks can be late by up to that much. For monitoring at 30 seconds and
  longer this is acceptable.
- A monitor that is due is found by an index, not by scanning every row.

## Alternatives considered

- **In-memory timers.** Lost on restart, duplicated across instances.
- **A queue (pg-boss, BullMQ).** Fine tools, but a lot of machinery for one
  recurring job type, and BullMQ would add Redis.
- **One leader process chosen with an advisory lock.** Works, but leaves a single
  process doing all the checks and needs failover logic. Claiming rows scales
  out with no extra code.
