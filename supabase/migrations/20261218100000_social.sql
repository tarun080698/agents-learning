-- Phase 0, the social layer: profiles, posts and their media, copies of trips, stars, follows, saves, questions,
-- place notes, reports and notifications. Additive only: one nullable column on trips and new tables.
-- Every new table is server only (RLS on, no policies), like feature_flags and booking_files.

-- A trip that was copied from another one points at it. The copy keeps working if the source is deleted.
alter table public.trips add column if not exists forked_from uuid references public.trips(id) on delete set null;
create index if not exists trips_forked_from_idx on public.trips (forked_from) where forked_from is not null;

-- One public profile per account. The handle is the address (/u/<handle>).
create table if not exists public.profiles (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  handle       text not null unique check (handle ~ '^[a-z0-9_]{3,24}$'),
  display_name text not null check (char_length(display_name) between 1 and 60),
  bio          text not null default '' check (char_length(bio) <= 280),
  home_airport text check (home_airport ~ '^[A-Z]{3}$'),
  avatar_path  text,
  -- The earned tick, recalculated by the nightly job. Never bought, never set by hand.
  tick         text check (tick in ('verified_traveler', 'trusted_guide')),
  tick_reason  text,
  tick_at      timestamptz,
  -- Seeded demo content (local development only), always labelled as such.
  demo         boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- A post is a whole trip. One post per trip.
create table if not exists public.posts (
  id              uuid primary key default gen_random_uuid(),
  trip_id         uuid not null unique references public.trips(id) on delete cascade,
  author_id       uuid not null references auth.users(id) on delete cascade,
  status          text not null default 'draft' check (status in ('draft', 'published', 'hidden', 'removed')),
  caption         text not null default '' check (char_length(caption) <= 2200),
  -- Up to three standout moments: { title, dayIndex, note }.
  moments         jsonb not null default '[]'::jsonb,
  -- "What I'd change" notes from the author.
  change_notes    text not null default '' check (char_length(change_notes) <= 1000),
  -- Optional spend log on top of the bookings: [{ label, amount }] in the trip's currency.
  spend           jsonb not null default '[]'::jsonb,
  -- What the feed card shows, built in code from the trip when the post is drafted or published.
  summary         jsonb not null default '{}'::jsonb,
  verified        text not null default 'planned' check (verified in ('planned', 'booked', 'verified')),
  origin_airport  text,
  destination     text,
  destination_key text,
  -- When the post becomes visible: at publishing, or when the traveler is home (the default).
  visible_from    timestamptz,
  published_at    timestamptz,
  -- "Earns from bookings": shown whenever the author can earn creator credits from it (FTC endorsement rules).
  earns           boolean not null default false,
  views           int not null default 0,
  demo            boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists posts_live_idx on public.posts (visible_from desc) where status = 'published';
create index if not exists posts_author_idx on public.posts (author_id, visible_from desc);
create index if not exists posts_origin_idx on public.posts (origin_airport, visible_from desc) where status = 'published';
create index if not exists posts_dest_idx on public.posts (destination_key) where status = 'published';

-- Photos and short clips (stored in the private post-media bucket, served through the app), or a pasted link
-- (Instagram, TikTok, YouTube) that is embedded, never copied.
create table if not exists public.post_media (
  id          uuid primary key default gen_random_uuid(),
  post_id     uuid not null references public.posts(id) on delete cascade,
  kind        text not null check (kind in ('image', 'video', 'embed')),
  path        text,
  url         text,
  provider    text,
  embed       jsonb,
  mime        text,
  alt         text not null default '' check (char_length(alt) <= 300),
  width       int,
  height      int,
  duration_ms int,
  day_index   int,
  ord         int not null default 0,
  created_at  timestamptz not null default now(),
  check ((kind = 'embed' and url is not null) or (kind <> 'embed' and path is not null))
);
create index if not exists post_media_post_idx on public.post_media (post_id, ord);

-- Every copy of a trip. Filled by a trigger when a trip is created with forked_from.
create table if not exists public.trip_forks (
  fork_trip_id   uuid primary key references public.trips(id) on delete cascade,
  source_trip_id uuid references public.trips(id) on delete set null,
  author_id      uuid not null references auth.users(id) on delete cascade,
  forker_id      uuid not null references auth.users(id) on delete cascade,
  created_at     timestamptz not null default now(),
  locked_at      timestamptz,
  booked_at      timestamptz,
  -- Whether this copy counts toward the author's stars: not a self-copy, not a guest, account at least 7 days old.
  counts         boolean not null default false
);
create index if not exists trip_forks_source_idx on public.trip_forks (source_trip_id);
create index if not exists trip_forks_author_idx on public.trip_forks (author_id);

-- A star: someone locked a copy of your trip (once per fan and trip). There is no star button.
create table if not exists public.stars (
  giver_id       uuid not null references auth.users(id) on delete cascade,
  receiver_id    uuid not null references auth.users(id) on delete cascade,
  source_trip_id uuid not null references public.trips(id) on delete cascade,
  fork_trip_id   uuid references public.trips(id) on delete set null,
  booked         boolean not null default false,
  created_at     timestamptz not null default now(),
  primary key (giver_id, source_trip_id)
);
create index if not exists stars_receiver_idx on public.stars (receiver_id);

-- Following comes from starring. Muting removes the follow and keeps it from coming back; the star stays.
create table if not exists public.follows (
  follower_id uuid not null references auth.users(id) on delete cascade,
  followee_id uuid not null references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);
create index if not exists follows_followee_idx on public.follows (followee_id);

create table if not exists public.mutes (
  user_id    uuid not null references auth.users(id) on delete cascade,
  muted_id   uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, muted_id)
);

create table if not exists public.saves (
  user_id    uuid not null references auth.users(id) on delete cascade,
  post_id    uuid not null references public.posts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, post_id)
);
create index if not exists saves_post_idx on public.saves (post_id);

-- Places a traveler wants to go: posts there rank higher for them.
create table if not exists public.wishlist (
  user_id         uuid not null references auth.users(id) on delete cascade,
  destination_key text not null,
  label           text not null,
  created_at      timestamptz not null default now(),
  primary key (user_id, destination_key)
);

-- "Ask the traveler".
create table if not exists public.post_questions (
  id          uuid primary key default gen_random_uuid(),
  post_id     uuid not null references public.posts(id) on delete cascade,
  asker_id    uuid not null references auth.users(id) on delete cascade,
  body        text not null check (char_length(body) between 3 and 500),
  place       text check (char_length(place) <= 200),
  answer      text check (char_length(answer) <= 1000),
  answered_at timestamptz,
  status      text not null default 'open' check (status in ('open', 'answered', 'hidden')),
  created_at  timestamptz not null default now()
);
create index if not exists post_questions_post_idx on public.post_questions (post_id, created_at);

-- What travelers who went said about a place (answered questions). Agents read these when the place comes up again.
create table if not exists public.place_notes (
  id              uuid primary key default gen_random_uuid(),
  place_key       text not null,
  place           text not null,
  destination_key text,
  note            text not null check (char_length(note) <= 1000),
  post_id         uuid references public.posts(id) on delete cascade,
  question_id     uuid references public.post_questions(id) on delete cascade,
  created_at      timestamptz not null default now()
);
create index if not exists place_notes_key_idx on public.place_notes (place_key);
create index if not exists place_notes_dest_idx on public.place_notes (destination_key);

create table if not exists public.reports (
  id          uuid primary key default gen_random_uuid(),
  post_id     uuid not null references public.posts(id) on delete cascade,
  reporter_id uuid not null references auth.users(id) on delete cascade,
  reason      text not null check (reason in ('spam', 'fake', 'unsafe', 'offensive', 'other')),
  note        text not null default '' check (char_length(note) <= 500),
  status      text not null default 'open' check (status in ('open', 'upheld', 'dismissed')),
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  unique (post_id, reporter_id)
);
create index if not exists reports_open_idx on public.reports (created_at) where status = 'open';

create table if not exists public.notifications (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  kind       text not null check (kind in ('copied', 'booked_copy', 'new_post', 'question', 'answer', 'tick', 'credit', 'koolee')),
  actor_id   uuid references auth.users(id) on delete set null,
  post_id    uuid references public.posts(id) on delete cascade,
  trip_id    uuid references public.trips(id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

alter table public.profiles enable row level security;
alter table public.posts enable row level security;
alter table public.post_media enable row level security;
alter table public.trip_forks enable row level security;
alter table public.stars enable row level security;
alter table public.follows enable row level security;
alter table public.mutes enable row level security;
alter table public.saves enable row level security;
alter table public.wishlist enable row level security;
alter table public.post_questions enable row level security;
alter table public.place_notes enable row level security;
alter table public.reports enable row level security;
alter table public.notifications enable row level security;

-- A trip created as a copy records the copy and who it came from.
create or replace function public.record_fork() returns trigger language plpgsql security definer set search_path = public as $$
declare v_author uuid;
begin
  if new.forked_from is null then return new; end if;
  select owner_id into v_author from public.trips where id = new.forked_from;
  if v_author is null then return new; end if;
  insert into public.trip_forks (fork_trip_id, source_trip_id, author_id, forker_id)
  values (new.id, new.forked_from, v_author, new.owner_id) on conflict do nothing;
  return new;
end $$;
drop trigger if exists trips_record_fork on public.trips;
create trigger trips_record_fork after insert on public.trips for each row execute function public.record_fork();

-- Locking a copy stars and follows its author (once per fan and trip); a copy that becomes booked marks the star booked.
create or replace function public.fork_progress() returns trigger language plpgsql security definer set search_path = public as $$
declare
  f public.trip_forks%rowtype;
  v_counts boolean;
  v_anon boolean;
  v_created timestamptz;
begin
  if new.forked_from is null or new.status is not distinct from old.status then return new; end if;
  select * into f from public.trip_forks where fork_trip_id = new.id;
  if not found then return new; end if;
  if new.status in ('ready', 'booked', 'traveling', 'completed') and f.locked_at is null then
    select coalesce(is_anonymous, false), created_at into v_anon, v_created from auth.users where id = f.forker_id;
    v_counts := f.forker_id <> f.author_id and not coalesce(v_anon, true) and v_created <= now() - interval '7 days';
    update public.trip_forks set locked_at = now(), counts = v_counts where fork_trip_id = new.id;
    if f.forker_id <> f.author_id then
      if v_counts and f.source_trip_id is not null then
        insert into public.stars (giver_id, receiver_id, source_trip_id, fork_trip_id)
        values (f.forker_id, f.author_id, f.source_trip_id, new.id) on conflict do nothing;
      end if;
      if not coalesce(v_anon, true) and not exists (select 1 from public.mutes m where m.user_id = f.forker_id and m.muted_id = f.author_id) then
        insert into public.follows (follower_id, followee_id) values (f.forker_id, f.author_id) on conflict do nothing;
      end if;
      insert into public.notifications (user_id, kind, actor_id, trip_id, data)
      values (f.author_id, 'copied', f.forker_id, f.source_trip_id, jsonb_build_object('counts', v_counts));
    end if;
  end if;
  if new.status = 'booked' and f.booked_at is null then
    update public.trip_forks set booked_at = now() where fork_trip_id = new.id;
    if f.source_trip_id is not null then
      update public.stars set booked = true where giver_id = f.forker_id and source_trip_id = f.source_trip_id;
    end if;
    if f.forker_id <> f.author_id then
      insert into public.notifications (user_id, kind, actor_id, trip_id, data)
      values (f.author_id, 'booked_copy', f.forker_id, f.source_trip_id, '{}'::jsonb);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trips_fork_progress on public.trips;
create trigger trips_fork_progress after update of status on public.trips for each row execute function public.fork_progress();

revoke execute on function public.record_fork from anon, authenticated;
revoke execute on function public.fork_progress from anon, authenticated;

-- Photos, clips and avatars. Private: the app serves them (published posts to anyone, drafts to their author).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('post-media', 'post-media', false, 52428800, array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime'])
on conflict (id) do nothing;
