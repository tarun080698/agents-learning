-- Phases 3 and 4, commerce: creator payouts (Stripe Connect), Stripe webhook bookkeeping, Koolee webhook events,
-- Price Lock, Studio Plus subscriptions, and the group cost split (a ledger of who owes the organizer what; no money
-- moves between travelers). Additive: new tables, three new nullable or defaulted columns on orders and order_items,
-- and two check constraints widened (wallet entry kinds, notification kinds). Server only: RLS on, no policies.
-- Every "on delete set null" key is deferrable initially deferred, like the commerce keys before it, so deleting an
-- account that clears several of them on one row in one statement is not refused half-way.

-- A creator's payout account: one Stripe Connect Express account (or a mock one) per traveler.
create table if not exists public.payout_accounts (
  user_id           uuid primary key references auth.users(id) on delete cascade,
  provider          text not null check (provider in ('mock', 'stripe')),
  mode              text not null check (mode in ('mock', 'sandbox', 'live')),
  account_ref       text not null unique,
  status            text not null default 'pending' check (status in ('pending', 'active', 'restricted', 'disabled')),
  payouts_enabled   boolean not null default false,
  details_submitted boolean not null default false,
  requirements      jsonb not null default '[]'::jsonb,
  disabled_reason   text,
  country           text not null default 'US' check (country ~ '^[A-Z]{2}$'),
  currency          text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- One payout: confirmed, non-demo creator credit moved to the creator's payout account. The wallet entry that takes
-- it out of the balance is written in the same transaction (idem_key 'payout:<id>'); a returned payout adds it back.
create table if not exists public.payouts (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid references auth.users(id) on delete set null deferrable initially deferred,
  provider     text not null check (provider in ('mock', 'stripe')),
  mode         text not null check (mode in ('mock', 'sandbox', 'live')),
  account_ref  text not null,
  amount_minor bigint not null check (amount_minor > 0),
  currency     text not null check (currency ~ '^[A-Z]{3}$'),
  status       text not null default 'processing' check (status in ('processing', 'paid', 'failed', 'returned')),
  transfer_ref text unique,
  failure      text,
  idem_key     text not null unique,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  paid_at      timestamptz
);
create index if not exists payouts_user_idx on public.payouts (user_id, created_at desc);

-- Stripe webhook events we have seen (payouts, Studio Plus), so a retried delivery is handled once.
create table if not exists public.stripe_events (
  id           text primary key,
  type         text not null,
  account      text,
  received_at  timestamptz not null default now(),
  processed_at timestamptz,
  error        text
);

-- Koolee's webhook events (pickup scheduled, picked up, at the airport, checked in, cancelled, refunded), stored
-- once per Koolee event id and tied to the trip through the click id Koolee echoes back.
create table if not exists public.koolee_events (
  id          text primary key check (char_length(id) between 1 and 120),
  type        text not null check (type in ('pickup_scheduled', 'picked_up', 'at_airport', 'checked_in', 'cancelled', 'refunded')),
  trip_id     uuid references public.trips(id) on delete cascade,
  user_id     uuid references auth.users(id) on delete cascade,
  reference   text,
  booking_ref text,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  data        jsonb not null default '{}'::jsonb
);
create index if not exists koolee_events_trip_idx on public.koolee_events (trip_id, occurred_at desc);

-- Price Lock: a fee holds a copied trip's checkout prices for 72 hours. Booked inside the window, the fee counts
-- toward the booking and a price rise is covered up to `cover_minor`; otherwise the fee is kept.
create table if not exists public.price_locks (
  id               uuid primary key default gen_random_uuid(),
  trip_id          uuid references public.trips(id) on delete set null deferrable initially deferred,
  user_id          uuid references auth.users(id) on delete set null deferrable initially deferred,
  source_trip_id   uuid references public.trips(id) on delete set null deferrable initially deferred,
  trip_version     int not null,
  status           text not null default 'pending' check (status in ('pending', 'active', 'used', 'expired', 'cancelled')),
  mode             text not null check (mode in ('mock', 'sandbox', 'live')),
  currency         text not null check (currency ~ '^[A-Z]{3}$'),
  total_minor      bigint not null check (total_minor > 0),
  fee_minor        bigint not null check (fee_minor > 0),
  cover_minor      bigint not null check (cover_minor >= 0),
  covered_minor    bigint not null default 0 check (covered_minor >= 0),
  items            jsonb not null default '[]'::jsonb,
  payment_provider text check (payment_provider in ('mock', 'stripe')),
  payment_ref      text,
  payment_status   text,
  -- The order that holds the lock's credits (set when its prices are held, kept when it is paid).
  order_id         uuid references public.orders(id) on delete set null deferrable initially deferred,
  terms_version    text not null,
  idem_key         text unique,
  expires_at       timestamptz,
  paid_at          timestamptz,
  used_at          timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists price_locks_user_idx on public.price_locks (user_id, created_at desc);
create index if not exists price_locks_trip_idx on public.price_locks (trip_id, created_at desc);
create index if not exists price_locks_expiry_idx on public.price_locks (expires_at) where status = 'active';
-- One lock in force per trip at a time.
create unique index if not exists price_locks_one_open_idx on public.price_locks (trip_id) where status in ('pending', 'active');

-- What a Price Lock cost us at checkout: each covered price rise and the fee counted toward the booking.
create table if not exists public.price_lock_claims (
  id            bigint generated always as identity primary key,
  lock_id       uuid not null references public.price_locks(id) on delete cascade,
  order_id      uuid references public.orders(id) on delete set null deferrable initially deferred,
  order_item_id uuid references public.order_items(id) on delete set null deferrable initially deferred,
  kind          text not null check (kind in ('price_rise', 'fee_credit')),
  item_ref      text not null,
  currency      text not null check (currency ~ '^[A-Z]{3}$'),
  locked_minor  bigint,
  paid_minor    bigint,
  covered_minor bigint not null check (covered_minor >= 0),
  created_at    timestamptz not null default now(),
  unique (lock_id, kind, item_ref)
);

-- Checkout lines carry the Price Lock credit they got; the order carries its lock and the fee counted toward it.
alter table public.order_items add column if not exists lock_credit_minor bigint not null default 0 check (lock_credit_minor >= 0);
alter table public.orders add column if not exists fee_credit_minor bigint not null default 0 check (fee_credit_minor >= 0);
alter table public.orders add column if not exists price_lock_id uuid;
alter table public.orders drop constraint if exists orders_price_lock_id_fkey;
alter table public.orders add constraint orders_price_lock_id_fkey foreign key (price_lock_id) references public.price_locks(id)
  on delete set null deferrable initially deferred not valid;
alter table public.orders validate constraint orders_price_lock_id_fkey;

-- Studio Plus: one row per subscription (mock, or Stripe Billing). Entitlements are read from the active one.
create table if not exists public.subscriptions (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid references auth.users(id) on delete set null deferrable initially deferred,
  plan                 text not null default 'plus_yearly',
  provider             text not null check (provider in ('mock', 'stripe')),
  mode                 text not null check (mode in ('mock', 'sandbox', 'live')),
  status               text not null check (status in ('pending', 'active', 'trialing', 'past_due', 'canceled', 'expired', 'incomplete')),
  price_minor          bigint not null check (price_minor >= 0),
  currency             text not null check (currency ~ '^[A-Z]{3}$'),
  interval             text not null default 'year' check (interval in ('month', 'year')),
  current_period_end   timestamptz,
  cancel_at_period_end boolean not null default false,
  customer_ref         text,
  subscription_ref     text unique,
  checkout_ref         text unique,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  canceled_at          timestamptz
);
create index if not exists subscriptions_user_idx on public.subscriptions (user_id, created_at desc);
-- At most one subscription in force per traveler.
create unique index if not exists subscriptions_one_live_idx on public.subscriptions (user_id) where status in ('active', 'trialing', 'past_due');

-- The group cost split: for a paid order on a group trip, each traveler's share of what the organizer paid. A ledger
-- only: Trip Studio never moves money between travelers. Members mark their share paid; the organizer confirms.
create table if not exists public.group_settlements (
  order_id     uuid not null references public.orders(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  trip_id      uuid references public.trips(id) on delete set null deferrable initially deferred,
  role         text not null check (role in ('organizer', 'member')),
  weight       numeric(6, 3) not null check (weight >= 0),
  amount_minor bigint not null check (amount_minor >= 0),
  currency     text not null check (currency ~ '^[A-Z]{3}$'),
  status       text not null check (status in ('organizer', 'owed', 'marked_paid', 'confirmed', 'waived', 'void')),
  marked_at    timestamptz,
  confirmed_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (order_id, user_id)
);
create index if not exists group_settlements_user_idx on public.group_settlements (user_id);
create index if not exists group_settlements_trip_idx on public.group_settlements (trip_id);

alter table public.payout_accounts enable row level security;
alter table public.payouts enable row level security;
alter table public.stripe_events enable row level security;
alter table public.koolee_events enable row level security;
alter table public.price_locks enable row level security;
alter table public.price_lock_claims enable row level security;
alter table public.subscriptions enable row level security;
alter table public.group_settlements enable row level security;

-- Wallet entry kinds: 'creator' is cash creator credit (a live commission's share once payouts are on); demo
-- creator credit keeps 'credit_demo'. Added NOT VALID, then validated (no long lock on the table).
alter table public.wallet_entries drop constraint if exists wallet_entries_kind_check;
alter table public.wallet_entries add constraint wallet_entries_kind_check
  check (kind in ('credit_demo', 'creator', 'match_credit', 'adjustment', 'payout')) not valid;
alter table public.wallet_entries validate constraint wallet_entries_kind_check;

-- Notification kinds: every current one, plus payout, price_lock, plus and settlement.
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'copied', 'booked_copy', 'new_post', 'question', 'answer', 'tick', 'credit', 'koolee',
  'group_join', 'group_vote', 'price_drop', 'booking',
  'payout', 'price_lock', 'plus', 'settlement'
)) not valid;
alter table public.notifications validate constraint notifications_kind_check;
