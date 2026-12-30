# 0001. Postgres behind a thin SQL layer, with PGlite for development and tests

Status: accepted

## Context

The data is relational and the queries are the interesting part: a partial
unique index decides whether an incident may open, `for update skip locked`
decides who checks a monitor, and uptime is an aggregate over a time window.
An ORM would hide exactly the statements this project is trying to get right.

It also has to be easy to run. A reviewer should be able to clone it and have a
working server without installing a database, and the tests should not need a
service container to run on a laptop.

## Decision

The app talks to a four-method interface, `Db`: `query`, `exec`, `transaction`
and `close`. Parameterised SQL goes in, plain rows come out.

- **Production:** a `pg` connection pool (`openPostgres`).
- **Development and tests:** PGlite, which is Postgres compiled to WASM
  (`openPglite`). It runs in process, in memory for tests and on disk under
  `data/` for local development. No install, no port.

Both run the same SQL files from `server/db/migrations`. A migration runner
applies unapplied files in order inside one transaction, holding
`pg_advisory_xact_lock`, so two instances starting at once cannot interleave.

Rows are mapped by hand in `server/dto.ts`. Casts such as `count(*)::int` and
`avg(...)::float8` make both drivers return plain numbers, so there is no
per-driver conversion code.

## Consequences

- The SQL that matters is on the page, and what a query does is what it says.
- The default test run is fast and needs nothing installed.
- PGlite is one connection, so it cannot prove anything about concurrent
  workers. `tests/pg.test.ts` runs against a real server when
  `TEST_DATABASE_URL` is set (CI does this with a Postgres service container),
  inside a throwaway schema that is dropped afterwards. It covers type shapes,
  rollback, unique-violation codes, the whole app on `pg`, and three scheduler
  workers ticking at once on a pool of ten connections.
- Mapping rows by hand is more typing than an ORM. For five tables that is a fair
  price for seeing every statement.

## Alternatives considered

- **An ORM or query builder.** Rejected for the reason above. The partial
  indexes and locking clauses would end up as raw SQL strings anyway.
- **SQLite for development.** Rejected because it is a different SQL dialect:
  `skip locked`, partial indexes with `where`, advisory locks and `timestamptz`
  behave differently or are missing, so passing tests would say little about
  production.
- **Serving PGlite over its TCP socket so tests exercise the `pg` driver.**
  Tried. After a SQL error (a deliberate unique violation) the shim closed the
  connection and the next query failed with "Connection terminated
  unexpectedly". The same code passes on a real Postgres 16, so I took it as a
  limitation of the shim, not a bug in the app, and it produced false failures.
  A real server is the honest test, so the `pg` tests are opt-in.
