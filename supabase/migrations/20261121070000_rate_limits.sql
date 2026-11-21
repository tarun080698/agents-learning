-- Per-user request counters for the web API (trip creation, actions). Fixed windows: one row per
-- (subject, bucket, window start); the API increments with an upsert and compares the count to its limit.
-- Server-side only, like tool_cache.
create table if not exists public.rate_limits (
  subject      text        not null,           -- auth user id
  bucket       text        not null,           -- e.g. 'trip_create:3600', 'action:60'
  window_start timestamptz not null,
  count        int         not null default 0,
  primary key (subject, bucket, window_start)
);
create index if not exists rate_limits_window_idx on public.rate_limits (window_start);

-- No policies on purpose: only the server (postgres / service role) reads and writes this table.
alter table public.rate_limits enable row level security;

-- The per-trip spend guard and the insights page both sum cost_ledger by trip.
create index if not exists cost_ledger_trip_idx on public.cost_ledger (trip_id);
