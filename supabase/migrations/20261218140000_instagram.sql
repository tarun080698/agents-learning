-- Instagram import (behind IG_IMPORT=1): one connected Instagram Business or Creator account per traveler, used to
-- pick their own posts and embed them (links only, never copies). Additive only. Server only: RLS on, no policies.
-- The access token is stored sealed (AES-256-GCM with APP_ENCRYPTION_KEY, bound to the user id): the database
-- never holds it in the clear.
create table if not exists public.instagram_connections (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  ig_user_id       text not null,
  username         text not null,
  account_type     text,
  token_sealed     text not null,
  token_expires_at timestamptz not null,
  scopes           text not null default '',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
-- For Meta's deauthorize and data-deletion callbacks, which name the Instagram user.
create index if not exists instagram_connections_ig_user_idx on public.instagram_connections (ig_user_id);

alter table public.instagram_connections enable row level security;
