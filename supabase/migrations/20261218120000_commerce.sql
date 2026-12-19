-- Phases 1 and 2, commerce: outbound partner links and their clicks, partner commissions, the wallet (append-only),
-- price snapshots taken at lock, checkout orders across providers, price watch and one-off commerce notices.
-- Additive only: new tables and one view, nothing existing changes. Money is integer minor units plus an ISO currency.
-- Every new table is server only (RLS on, no policies), like feature_flags, booking_files and the social tables.

-- An outbound link shown on a trip page (activity tickets, a hotel, an eSIM, insurance, Koolee). One row per trip,
-- viewer, partner, product and item; every visit to /go/<id> adds a click. `credit_user_id` is the author credited
-- when it books: the post's author on someone else's trip page, or the source trip's author on a copied trip.
create table if not exists public.commerce_links (
  id             text primary key check (id ~ '^[A-Za-z0-9_-]{8,32}$'),
  trip_id        uuid not null references public.trips(id) on delete cascade,
  post_id        uuid references public.posts(id) on delete set null,
  viewer_key     text not null,
  viewer_id      uuid references auth.users(id) on delete cascade,
  credit_user_id uuid references auth.users(id) on delete set null,
  source_trip_id uuid references public.trips(id) on delete set null,
  fork_trip_id   uuid references public.trips(id) on delete set null,
  partner        text not null check (partner in ('getyourguide', 'viator', 'booking', 'airalo', 'insurance', 'koolee')),
  product        text not null check (product in ('activity', 'hotel', 'esim', 'insurance', 'koolee')),
  item_ref       text not null default '',
  label          text not null default '',
  dest           text not null check (dest ~ '^https://'),
  sub_param      text,
  affiliate      boolean not null default false,
  -- Owner-only links (Koolee carries the flight date and party size): /go answers only the viewer they were made for.
  private        boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index if not exists commerce_links_key_idx on public.commerce_links (trip_id, viewer_key, partner, product, item_ref);
create index if not exists commerce_links_credit_idx on public.commerce_links (credit_user_id) where credit_user_id is not null;

-- Every visit to /go/<link>. The click id travels to the partner as its sub id, so a commission report names it.
create table if not exists public.commerce_clicks (
  id         text primary key check (id ~ '^[A-Za-z0-9_-]{8,40}$'),
  link_id    text not null references public.commerce_links(id) on delete cascade,
  viewer_id  uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists commerce_clicks_link_idx on public.commerce_clicks (link_id, created_at desc);

-- Checkout orders: one per "Book this trip", with items across providers. Kept when the trip or account goes
-- (accounting); the mode says whether any money was real.
create table if not exists public.orders (
  id               uuid primary key default gen_random_uuid(),
  trip_id          uuid references public.trips(id) on delete set null,
  user_id          uuid references auth.users(id) on delete set null,
  status           text not null default 'quoted' check (status in ('quoted', 'held', 'paying', 'confirmed', 'partial', 'failed', 'cancelled', 'expired')),
  mode             text not null check (mode in ('mock', 'sandbox', 'live')),
  currency         text not null check (currency ~ '^[A-Z]{3}$'),
  -- What the checkout charges (Koolee is paid on Koolee's own page and is not in it).
  charge_minor     bigint not null default 0 check (charge_minor >= 0),
  captured_minor   bigint not null default 0 check (captured_minor >= 0),
  refunded_minor   bigint not null default 0 check (refunded_minor >= 0),
  payment_provider text check (payment_provider in ('mock', 'stripe')),
  payment_ref      text,
  payment_status   text,
  -- A copied trip: the trip it came from and the author credited for its bookings.
  source_trip_id   uuid references public.trips(id) on delete set null,
  credit_user_id   uuid references auth.users(id) on delete set null,
  idem_key         text unique,
  error            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists orders_user_idx on public.orders (user_id, created_at desc);
create index if not exists orders_trip_idx on public.orders (trip_id, created_at desc);

create table if not exists public.order_items (
  id                 uuid primary key default gen_random_uuid(),
  order_id           uuid not null references public.orders(id) on delete cascade,
  kind               text not null check (kind in ('stay', 'flight', 'activity', 'koolee')),
  provider           text not null,
  item_ref           text not null,
  slot_id            text,
  activity_id        text,
  label              text not null,
  detail             text,
  status             text not null default 'quoted' check (status in ('quoted', 'unavailable', 'held', 'confirmed', 'failed', 'cancelled', 'handoff')),
  quoted_minor       bigint not null check (quoted_minor >= 0),
  amount_minor       bigint not null check (amount_minor >= 0),
  currency           text not null check (currency ~ '^[A-Z]{3}$'),
  quote_ref          text,
  hold_ref           text,
  hold_expires_at    timestamptz,
  booking_ref        text,
  confirmation_code  text,
  -- The source author's price for this item, scaled to this party (copied trips only), and the credit it earned.
  snapshot_minor     bigint,
  match_credit_minor bigint not null default 0 check (match_credit_minor >= 0),
  commission_minor   bigint not null default 0 check (commission_minor >= 0),
  attached           boolean not null default false,
  details            jsonb not null default '{}'::jsonb,
  error              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (order_id, item_ref)
);
create index if not exists order_items_held_idx on public.order_items (hold_expires_at) where status = 'held';

-- What happened to an order, in order (quotes, holds, payment steps, each confirmation or failure, refunds).
create table if not exists public.order_events (
  id         bigint generated always as identity primary key,
  order_id   uuid not null references public.orders(id) on delete cascade,
  item_id    uuid references public.order_items(id) on delete cascade,
  type       text not null,
  data       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists order_events_order_idx on public.order_events (order_id, id);

-- Commission we earn on a booking: reported by a partner (affiliate report or webhook) or written by our own
-- checkout. Idempotent on (partner, external_id). The creator share (11%) is credited when it is confirmed.
create table if not exists public.commissions (
  id                  uuid primary key default gen_random_uuid(),
  partner             text not null,
  external_id         text not null,
  click_id            text references public.commerce_clicks(id) on delete set null,
  order_item_id       uuid references public.order_items(id) on delete set null,
  trip_id             uuid references public.trips(id) on delete set null,
  traveler_id         uuid references auth.users(id) on delete set null,
  credit_user_id      uuid references auth.users(id) on delete set null,
  status              text not null default 'pending' check (status in ('pending', 'confirmed', 'reversed')),
  mode                text not null default 'live' check (mode in ('mock', 'sandbox', 'live')),
  booking_minor       bigint check (booking_minor >= 0),
  commission_minor    bigint not null check (commission_minor >= 0),
  currency            text not null check (currency ~ '^[A-Z]{3}$'),
  creator_share_bps   int not null default 0 check (creator_share_bps between 0 and 10000),
  creator_share_minor bigint not null default 0 check (creator_share_minor >= 0),
  -- Mock bookings confirm themselves after this (the stay is over); real ones wait for the partner.
  confirm_after       timestamptz,
  occurred_at         timestamptz not null default now(),
  confirmed_at        timestamptz,
  reversed_at         timestamptz,
  raw                 jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (partner, external_id)
);
create index if not exists commissions_credit_idx on public.commissions (credit_user_id) where credit_user_id is not null;
create index if not exists commissions_trip_idx on public.commissions (trip_id);
create index if not exists commissions_due_idx on public.commissions (confirm_after) where status = 'pending';

-- The wallet: entries are only ever added. Phase 1 creator earnings are demo credit (`demo`), never cash, until
-- payouts go live. `idem_key` makes every credit, reversal and payout happen once.
create table if not exists public.wallet_entries (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  kind          text not null check (kind in ('credit_demo', 'match_credit', 'adjustment', 'payout')),
  amount_minor  bigint not null check (amount_minor <> 0),
  currency      text not null check (currency ~ '^[A-Z]{3}$'),
  demo          boolean not null default true,
  idem_key      text not null unique,
  commission_id uuid references public.commissions(id),
  order_id      uuid references public.orders(id),
  trip_id       uuid references public.trips(id) on delete set null,
  note          text not null default '' check (char_length(note) <= 300),
  created_at    timestamptz not null default now()
);
create index if not exists wallet_entries_user_idx on public.wallet_entries (user_id, id desc);

-- Append-only: direct updates and deletes are refused. Changes made by a foreign key (an account or trip that goes)
-- run one trigger level deeper and are let through.
create or replace function public.wallet_entries_append_only() returns trigger language plpgsql set search_path = public as $$
begin
  if pg_trigger_depth() < 2 then
    raise exception 'wallet entries are append-only (add an adjustment instead)';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists wallet_entries_append_only on public.wallet_entries;
create trigger wallet_entries_append_only before update or delete on public.wallet_entries
  for each row execute function public.wallet_entries_append_only();
revoke execute on function public.wallet_entries_append_only from anon, authenticated;

-- Balances per user, currency and demo flag. Runs with the caller's rights, so RLS on the table still applies.
create or replace view public.wallet_balances with (security_invoker = true) as
  select user_id, currency, demo, sum(amount_minor)::bigint as balance_minor, count(*)::int as entries, max(created_at) as last_at
  from public.wallet_entries group by user_id, currency, demo;
revoke all on public.wallet_balances from anon, authenticated;

-- What each priced item cost when the trip was locked (one header per trip version, then its items).
create table if not exists public.price_snapshots (
  trip_id      uuid not null references public.trips(id) on delete cascade,
  trip_version int not null,
  currency     text not null check (currency ~ '^[A-Z]{3}$'),
  party        int not null check (party > 0),
  nights       int,
  total_minor  bigint not null default 0,
  locked_at    timestamptz,
  captured_at  timestamptz not null default now(),
  primary key (trip_id, trip_version)
);

create table if not exists public.price_snapshot_items (
  trip_id      uuid not null,
  trip_version int not null,
  item_ref     text not null,
  kind         text not null check (kind in ('flight', 'stay', 'activity')),
  label        text not null,
  amount_minor bigint not null check (amount_minor >= 0),
  currency     text not null check (currency ~ '^[A-Z]{3}$'),
  nights       int,
  freshness    text,
  -- What a re-quote needs: name, place, dates, party.
  details      jsonb not null default '{}'::jsonb,
  primary key (trip_id, trip_version, item_ref),
  foreign key (trip_id, trip_version) references public.price_snapshots(trip_id, trip_version) on delete cascade
);

-- Price watch: the latest re-quote of each unbooked item of an upcoming trip, and the price last told about.
create table if not exists public.price_watch (
  trip_id        uuid not null references public.trips(id) on delete cascade,
  item_ref       text not null,
  kind           text not null check (kind in ('flight', 'stay', 'activity')),
  label          text not null,
  currency       text not null check (currency ~ '^[A-Z]{3}$'),
  baseline_minor bigint not null,
  last_minor     bigint not null,
  notified_minor bigint,
  checked_at     timestamptz not null default now(),
  notified_at    timestamptz,
  primary key (trip_id, item_ref)
);
create index if not exists price_watch_checked_idx on public.price_watch (checked_at);

-- One-off commerce notices per trip (the Koolee 72-hour reminder, ...): a row means it was sent.
create table if not exists public.commerce_notices (
  trip_id    uuid not null references public.trips(id) on delete cascade,
  key        text not null,
  created_at timestamptz not null default now(),
  primary key (trip_id, key)
);

alter table public.commerce_links enable row level security;
alter table public.commerce_clicks enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_events enable row level security;
alter table public.commissions enable row level security;
alter table public.wallet_entries enable row level security;
alter table public.price_snapshots enable row level security;
alter table public.price_snapshot_items enable row level security;
alter table public.price_watch enable row level security;
alter table public.commerce_notices enable row level security;
