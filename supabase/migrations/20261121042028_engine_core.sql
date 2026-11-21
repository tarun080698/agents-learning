-- Trip Engine core schema (M0). Local only.
create extension if not exists pgmq;
create extension if not exists vector;

-- Trips: projection of the ledger, owned by one user (simple auth: auth.users).
create table public.trips (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  status      text not null default 'draft'
              check (status in ('draft','planning','ready','booked','traveling','completed','archived')),
  title       text not null default 'New trip',
  brief       jsonb not null default '{}'::jsonb,
  version     int  not null default 0,
  progress    jsonb not null default '{"required":0,"decided":0}'::jsonb,
  next_action jsonb,
  last_seq    bigint not null default 0,
  share_token text unique,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index trips_owner_idx on public.trips(owner_id, updated_at desc);

-- Append-only event ledger. (trip_id, seq) is the strict order.
create table public.trip_events (
  trip_id    uuid not null references public.trips(id) on delete cascade,
  seq        bigint not null,
  type       text not null,
  actor      jsonb not null,           -- {kind:'user'|'agent'|'system', id}
  payload    jsonb not null default '{}'::jsonb,
  caused_by  jsonb,
  created_at timestamptz not null default now(),
  primary key (trip_id, seq)
);

-- Append helper: assigns the next seq atomically and bumps trips.last_seq.
create or replace function public.append_event(p_trip uuid, p_type text, p_actor jsonb, p_payload jsonb, p_caused_by jsonb default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_seq bigint;
begin
  update trips set last_seq = last_seq + 1, updated_at = now() where id = p_trip returning last_seq into v_seq;
  if v_seq is null then raise exception 'trip % not found', p_trip; end if;
  insert into trip_events(trip_id, seq, type, actor, payload, caused_by) values (p_trip, v_seq, p_type, p_actor, p_payload, p_caused_by);
  return v_seq;
end $$;
revoke execute on function public.append_event from anon, authenticated;

create table public.slots (
  trip_id     uuid not null references public.trips(id) on delete cascade,
  slot_id     text not null,
  kind        text not null,
  required    boolean not null default true,
  depends_on  text[] not null default '{}',
  status      text not null default 'empty'
              check (status in ('empty','researching','options_ready','decided','locked','stale','failed','waived')),
  inputs_hash text,
  speculative boolean not null default false,
  decision    jsonb,
  updated_at  timestamptz not null default now(),
  primary key (trip_id, slot_id)
);

create table public.options (
  id          uuid primary key default gen_random_uuid(),
  trip_id     uuid not null references public.trips(id) on delete cascade,
  slot_id     text not null,
  run_id      uuid,
  role        text check (role in ('best_fit','best_value','wildcard')),
  title       text not null,
  data        jsonb not null,           -- facts, photos, price{freshness,checkedAt}, scores
  sources     jsonb not null check (jsonb_typeof(sources) = 'array' and jsonb_array_length(sources) >= 1),
  status      text not null default 'proposed' check (status in ('proposed','chosen','rejected','expired')),
  rejection   text,
  created_at  timestamptz not null default now()
);
create index options_slot_idx on public.options(trip_id, slot_id);

create table public.cards (
  id         uuid primary key default gen_random_uuid(),
  trip_id    uuid not null references public.trips(id) on delete cascade,
  type       text not null,
  slot_id    text,
  payload    jsonb not null,
  score      jsonb not null default '{}'::jsonb,
  state      text not null default 'candidate' check (state in ('candidate','shown','answered','retired')),
  shown_at   timestamptz,
  created_at timestamptz not null default now()
);
create index cards_trip_state_idx on public.cards(trip_id, state, created_at);

create table public.runs (
  id         uuid primary key default gen_random_uuid(),
  trip_id    uuid not null references public.trips(id) on delete cascade,
  trigger    text not null check (trigger in ('user_action','speculative','resume_check','monitor','amend')),
  status     text not null default 'queued' check (status in ('queued','running','waiting_user','done','failed','cancelled')),
  budget     jsonb not null default '{}'::jsonb,
  usage      jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.tasks (
  id              uuid primary key default gen_random_uuid(),
  run_id          uuid not null references public.runs(id) on delete cascade,
  trip_id         uuid not null references public.trips(id) on delete cascade,
  agent           text not null,
  slot_id         text,
  depends_on      uuid[] not null default '{}',
  status          text not null default 'pending' check (status in ('pending','running','done','failed','cancelled')),
  attempt         int not null default 0,
  idempotency_key text not null,
  input           jsonb not null default '{}'::jsonb,
  output          jsonb,
  error           text,
  progress        jsonb not null default '[]'::jsonb,
  started_at      timestamptz,
  finished_at     timestamptz,
  unique (trip_id, idempotency_key)
);
create index tasks_run_idx on public.tasks(run_id);

create table public.taste_profiles (
  trip_id    uuid primary key references public.trips(id) on delete cascade,
  traits     jsonb not null default '{}'::jsonb,
  evidence   jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create table public.memories (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  key        text not null,
  value      jsonb not null,
  hard       boolean not null default false,
  source     text not null check (source in ('stated','inferred','confirmed')),
  confidence real not null default 0.5,
  evidence   jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  unique (user_id, key)
);

create table public.destination_packs (
  id          text not null,
  version     int  not null,
  destination text not null,
  data        jsonb not null,
  embedding   vector(1024),
  built_at    timestamptz not null default now(),
  primary key (id, version)
);

create table public.cost_ledger (
  id                bigint generated always as identity primary key,
  trip_id           uuid references public.trips(id) on delete cascade,
  run_id            uuid,
  task_id           uuid,
  agent             text,
  model             text,
  input_tokens      int,
  output_tokens     int,
  cache_read_tokens int,
  searches          int,
  api_calls         int,
  usd               numeric(10,5),
  created_at        timestamptz not null default now()
);

-- Job queue for the worker (Supabase Queues / pgmq).
select pgmq.create('agent_tasks');

-- Row-level security: owners read their own trips; the worker uses the service role.
alter table public.trips enable row level security;
alter table public.trip_events enable row level security;
alter table public.slots enable row level security;
alter table public.options enable row level security;
alter table public.cards enable row level security;
alter table public.runs enable row level security;
alter table public.tasks enable row level security;
alter table public.taste_profiles enable row level security;
alter table public.memories enable row level security;
alter table public.cost_ledger enable row level security;
alter table public.destination_packs enable row level security;

create policy trips_owner on public.trips for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy memories_owner on public.memories for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy packs_read on public.destination_packs for select using (true);
do $$ declare t text; begin
  foreach t in array array['trip_events','slots','options','cards','runs','tasks','taste_profiles','cost_ledger'] loop
    execute format('create policy %I on public.%I for select using (exists (select 1 from public.trips tr where tr.id = trip_id and tr.owner_id = auth.uid()))', t || '_owner_read', t);
  end loop;
end $$;

-- Realtime: the Studio subscribes to these.
alter publication supabase_realtime add table public.trip_events, public.cards, public.slots, public.tasks;
