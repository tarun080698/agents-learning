-- Group trips: an organizer invites friends to a trip; they see it read-only, vote on the open choices (taste duels
-- and option picks), and split the cost at checkout. The organizer still decides; votes are shown to them.
-- Server-only tables: RLS on, no policies (the app reads them with the service connection).

create table if not exists public.trip_members (
  trip_id      uuid not null references public.trips(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  role         text not null default 'member' check (role in ('organizer', 'member')),
  -- Relative share of the cost (1 = an equal share); the organizer can change it before checkout.
  share_weight numeric(6, 3) not null default 1 check (share_weight >= 0 and share_weight <= 100),
  invited_by   uuid references auth.users(id) on delete set null,
  joined_at    timestamptz not null default now(),
  primary key (trip_id, user_id)
);
create index if not exists trip_members_user_idx on public.trip_members (user_id);

create table if not exists public.trip_invites (
  token      text primary key check (char_length(token) between 16 and 64),
  trip_id    uuid not null references public.trips(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  max_uses   int not null default 11 check (max_uses between 1 and 50),
  uses       int not null default 0,
  expires_at timestamptz not null default now() + interval '14 days',
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists trip_invites_trip_idx on public.trip_invites (trip_id);

-- One vote per member and question. target is 'duel:<card id>' (choice 'a' or 'b') or 'slot:<slot id>' (choice: an option id).
create table if not exists public.trip_votes (
  trip_id    uuid not null references public.trips(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  target     text not null check (char_length(target) <= 120),
  choice     text not null check (char_length(choice) <= 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (trip_id, user_id, target)
);
create index if not exists trip_votes_target_idx on public.trip_votes (trip_id, target);

alter table public.trip_members enable row level security;
alter table public.trip_invites enable row level security;
alter table public.trip_votes enable row level security;

-- New notification kinds: someone joined your group trip, the group voted, a watched price dropped, a booking update.
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'copied', 'booked_copy', 'new_post', 'question', 'answer', 'tick', 'credit', 'koolee',
  'group_join', 'group_vote', 'price_drop', 'booking'
));
