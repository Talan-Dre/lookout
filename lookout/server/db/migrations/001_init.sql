create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  -- Random, unguessable-enough public handle for the status page URL.
  status_slug text not null unique,
  created_at timestamptz not null default now()
);

-- Opaque session tokens. Only the SHA-256 of the token is stored (see ADR 0004).
create table sessions (
  token_hash text primary key,
  user_id uuid not null references users (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index sessions_user_idx on sessions (user_id);
create index sessions_expiry_idx on sessions (expires_at);

create table monitors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('http', 'tcp')),
  -- A URL for http, host:port for tcp.
  target text not null,
  interval_seconds int not null check (interval_seconds between 1 and 86400),
  timeout_ms int not null default 5000 check (timeout_ms between 500 and 30000),
  -- Null means any 2xx or 3xx counts as up.
  expected_status int check (expected_status between 100 and 599),
  paused boolean not null default false,
  is_public boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'up', 'down')),
  consecutive_failures int not null default 0,
  next_check_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index monitors_user_idx on monitors (user_id, created_at);
-- The scheduler's only hot query: what is due, soonest first.
create index monitors_due_idx on monitors (next_check_at) where not paused;

create table checks (
  id bigint generated always as identity primary key,
  monitor_id uuid not null references monitors (id) on delete cascade,
  checked_at timestamptz not null default now(),
  ok boolean not null,
  latency_ms int,
  status_code int,
  error text
);
create index checks_monitor_time_idx on checks (monitor_id, checked_at desc);
create index checks_time_idx on checks (checked_at);

create table incidents (
  id bigint generated always as identity primary key,
  monitor_id uuid not null references monitors (id) on delete cascade,
  started_at timestamptz not null,
  resolved_at timestamptz,
  reason text
);
create index incidents_monitor_idx on incidents (monitor_id, started_at desc);
-- At most one open incident per monitor, enforced by the database rather than by hope.
create unique index incidents_one_open_idx on incidents (monitor_id) where resolved_at is null;
