-- After the plan: feature flags, uploaded booking confirmations, and two columns on trips.

-- Experiment and kill-switch flags. Every flag has a safe default in code (packages/engine/src/flags.ts);
-- a row here overrides it. Edited on /admin ("Flags"), read by the engine and cached for a few seconds.
create table if not exists public.feature_flags (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.feature_flags enable row level security; -- no policies: server only

-- Booking confirmations a traveler uploaded (PDF, image, .eml). Private: only the server reads the bytes.
-- `text` holds what could be read without a model (an .eml body, a text file).
create table if not exists public.booking_files (
  id         uuid primary key default gen_random_uuid(),
  trip_id    uuid not null references public.trips(id) on delete cascade,
  owner_id   uuid not null references auth.users(id) on delete cascade,
  name       text not null,
  mime       text not null,
  size       int  not null check (size >= 0 and size <= 8388608),
  bytes      bytea not null,
  text       text,
  created_at timestamptz not null default now()
);
create index if not exists booking_files_trip_idx on public.booking_files (trip_id);
alter table public.booking_files enable row level security; -- no policies: server only

-- The flag values in effect when the trip was created (insights group the funnel by them), and when the
-- Trip Monitor last looked at the trip (so two schedulers never check the same trip twice in a row).
alter table public.trips add column if not exists flags jsonb;
alter table public.trips add column if not exists monitor_checked_at timestamptz;
create index if not exists trips_monitor_idx on public.trips (monitor_checked_at) where status in ('ready', 'booked', 'traveling');
