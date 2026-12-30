# Lookout

Lookout watches websites and servers. You give it a web address or a host and port, it checks on a schedule, keeps every result, opens an incident when something stays down, and publishes a public status page.

It is a small full-stack project with one rule: every part is something I can explain. The server is Fastify and TypeScript on Postgres, the client is React, and the security-sensitive parts (a service that makes requests to addresses other people choose, and sessions) are written out and tested, not left to defaults.

![Lookout dashboard](docs/dashboard.png)

Each bar in the strip is one check, newest on the right. Teal passed, red failed, grey hasn't happened yet.

## Run it

You need Node 22. You do not need a database: in development Lookout uses PGlite (Postgres compiled to WASM) and stores it under `data/`.

```bash
npm install
npm run dev:server    # API on http://localhost:3000
npm run dev:web       # React app on http://localhost:5173, proxying /api to the server
```

Open http://localhost:5173 and create an account.

By default Lookout refuses to monitor private addresses, `localhost` included (see [why](docs/adr/0003-ssrf-guard-at-connect-time.md)). To try it against something on your own machine, start the server with `ALLOW_PRIVATE_TARGETS=true`.

To run the production build, which serves the React app from the same server:

```bash
npm run build
npm start             # http://localhost:3000
```

With Docker, which brings its own Postgres:

```bash
docker compose up --build
```

## How it fits together

```mermaid
flowchart LR
  B[Browser<br/>React app] -- "JSON, session cookie" --> A
  subgraph S[One Node process]
    A[Fastify API<br/>and static files]
    C[Scheduler loop]
  end
  A --> D[(Postgres)]
  C -- "claims due monitors<br/>with a lease" --> D
  C -- "HTTP GET or TCP connect,<br/>through the SSRF guard" --> T[Monitored services]
  V[Anyone] -- "/status/:slug" --> A
```

The scheduler runs inside the server process, and any number of processes can run side by side against one database: each claims the monitors that are due with a single `update ... for update skip locked` statement, and the claim doubles as a lease. A process that dies loses nothing; its monitors become due again when the lease runs out.

### Decisions

Each of these has a short write-up of the problem, the choice and what it costs.

| Decision | Why it matters |
| --- | --- |
| [Postgres behind a thin SQL layer, PGlite for dev and tests](docs/adr/0001-postgres-behind-a-thin-sql-layer.md) | The statements that matter (partial unique index, `skip locked`) stay visible, and tests need no install |
| [A scheduler that claims work with a lease](docs/adr/0002-claim-with-lease-scheduler.md) | Safe with several instances, survives crashes, and one failed request is not an outage |
| [Blocking private targets at connect time](docs/adr/0003-ssrf-guard-at-connect-time.md) | A monitoring service makes requests to addresses it is given, so DNS rebinding and redirects are handled |
| [Opaque session tokens, not JWTs](docs/adr/0004-opaque-session-tokens.md) | Sign-out is real, and the database holds only hashes |

### Layout

```
server/
  app.ts            Fastify setup: hooks, security headers, error handling, static files
  config.ts         Environment, validated once at startup
  routes/           auth, monitors, public status and config
  checks/           http and tcp checkers, the SSRF guard, scheduler, state machine
  db/               Db interface, pg and PGlite drivers, SQL migrations
shared/types.ts     API response types, imported by server and client
web/src/            React app: pages, the heartbeat strip, latency chart, a small router
tests/              vitest, see below
docs/adr/           decision records
```

## Configuration

Everything is an environment variable with a default; see [`.env.example`](.env.example).

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | unset | Postgres connection string. Unset means PGlite under `DATA_DIR` |
| `PORT`, `HOST` | `3000`, `0.0.0.0` | Where to listen |
| `COOKIE_SECURE` | on in production | Mark the session cookie `Secure`. Turn off only when serving plain HTTP, for example on localhost |
| `TRUST_PROXY` | off | Turn on behind a reverse proxy, so rate limits see the real client address |
| `ALLOW_REGISTRATION` | on | Turn off to close sign-ups once your accounts exist |
| `ALLOW_PRIVATE_TARGETS` | off | Let monitors reach private and loopback addresses |
| `MIN_INTERVAL_SECONDS` | `30` | Shortest check interval a user may choose |
| `MAX_MONITORS_PER_USER` | `10` | Cap per account |
| `FAILURE_THRESHOLD` | `2` | Consecutive failures before a monitor is down |
| `RETENTION_DAYS` | `30` | How long check history is kept |
| `SESSION_DAYS` | `14` | Session lifetime |
| `RATE_LIMIT` | on | Rate limits on sign-up, sign-in and check-now |
| `SCHEDULER_INTERVAL_MS` | `5000` | How often the scheduler looks for due monitors |

## API

All bodies are JSON. Errors look like `{ "error": { "code": "...", "message": "..." } }`. Another user's monitor returns 404, never 403, so ids cannot be probed.

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/auth/register` | none | Create an account and sign in (5 per minute) |
| `POST /api/auth/login` | none | Sign in (10 per minute) |
| `POST /api/auth/logout` | session | End the session |
| `GET /api/auth/me` | session | The current user; 401 when signed out |
| `GET /api/monitors` | session | List monitors with recent results and 24 hour uptime |
| `POST /api/monitors` | session | Create a monitor |
| `GET /api/monitors/:id` | session | Detail: 7 and 30 day uptime, latency, last 100 checks, incidents |
| `PATCH /api/monitors/:id` | session | Edit, pause or resume. Changing the target resets its state |
| `DELETE /api/monitors/:id` | session | Delete with its history |
| `POST /api/monitors/:id/check` | session | Run a check now (10 per minute) |
| `GET /api/status/:slug` | none | Public status page data: names, state and uptime, never targets |
| `GET /api/config` | none | Limits the forms need |
| `GET /api/health` | none | 200 when the database answers |

## Tests

```bash
npm test               # everything, against in-process PGlite
npm run typecheck      # server, shared types, tests and the React app
```

What the suite covers:

- **The SSRF guard**: every IPv4 and IPv6 private range, numeric and mapped encodings of loopback, trailing-dot hosts, DNS rebinding (a stubbed lookup that returns loopback), and that redirects are not followed.
- **Checks and incidents**: 200, 500, expected status, timeout, refused connection, and the state machine: threshold, one open incident at a time, recovery, retry timing, a monitor deleted mid-check.
- **The scheduler**: claiming, no double claim between workers, leases, paused monitors, a full outage from first failure to recovery, retention.
- **Accounts and access**: sign-up, sign-in, sessions, only hashes stored, cross-user isolation on every monitor route, validation, and the public status page never leaking a target.
- **The database**: migrations are applied once and are safe to race, and the schema rejects impossible values.

`tests/pg.test.ts` runs the app on the real `pg` driver against a real Postgres server, including three scheduler workers ticking at once. It is skipped unless you point it at a disposable server:

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npm test
```

It works inside a throwaway schema and drops it afterwards.

## Deploying

The `Dockerfile` builds the client and server and runs as a non-root user with a health check. `docker-compose.yml` runs it with Postgres. Behind HTTPS, set `TRUST_PROXY=true` and leave `COOKIE_SECURE` on. The compose file turns it off so that `http://localhost:3000` works, so change that line before exposing it.

## What I would add next

- Alerts. Today an incident is visible but nothing is sent. Email or a webhook on open and resolve is the next feature, and the incident table already has the events.
- Checks from more than one place, so a regional network problem is not reported as an outage.
- Egress rules at the network level. The connect-time guard is the application's defence; a firewall rule that stops the container reaching internal ranges is the right second layer.
- Password reset by email.
