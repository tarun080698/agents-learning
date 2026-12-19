-- Taps and shares for the cheap tests in the roadmap: "Copy this trip" taps on trip pages (test 1) and story card and
-- route reel shares (test 5). Written by the server only.
create table if not exists public.social_events (
  id         bigint generated always as identity primary key,
  kind       text not null check (kind in ('copy_tap', 'share', 'download', 'link_copy')),
  -- For share, download and link_copy: what was shared.
  channel    text check (channel in ('card', 'reel')),
  post_id    uuid not null references public.posts(id) on delete cascade,
  -- Null for a visitor who is not signed in.
  user_id    uuid references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  check ((kind = 'copy_tap') = (channel is null))
);
create index if not exists social_events_kind_idx on public.social_events (kind, created_at desc);
create index if not exists social_events_post_idx on public.social_events (post_id);
alter table public.social_events enable row level security;

-- Where a copy came from, when the visitor arrived through a story card or route reel link. Null when unknown.
alter table public.trip_forks add column if not exists via text check (via in ('story', 'reel'));
