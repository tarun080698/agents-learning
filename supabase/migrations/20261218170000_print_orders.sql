-- Printed trip books: an author orders printed copies of their own post's book (mock printer and mock payment by
-- default; Lulu with PRINT_ORDERS=1 and its keys, Stripe test mode when keyed). Also Meta's data-deletion callback
-- needs the app-scoped Instagram id. Additive only: one new table, one new private bucket, one new nullable column.
-- Server only, like the other commerce and social tables: RLS on, no policies.

-- One row per order. Money is integer minor units plus an ISO currency. Kept when the post or the account goes
-- (accounting), but the shipping address and contact email are personal data: they live in this row only, are
-- never logged, and are cleared 90 days after the order is final (shipped, rejected, cancelled or failed), or
-- right away once the account is gone or an unpaid order is abandoned.
create table if not exists public.print_orders (
  id                 uuid primary key default gen_random_uuid(),
  post_id            uuid references public.posts(id) on delete set null,
  user_id            uuid references auth.users(id) on delete set null,
  status             text not null default 'quoted' check (status in ('quoted', 'paid', 'submitting', 'submitted', 'in_production', 'shipped', 'rejected', 'cancelled', 'failed')),
  quantity           integer not null check (quantity between 1 and 20),
  shipping_level     text not null check (shipping_level in ('MAIL', 'PRIORITY_MAIL', 'GROUND', 'EXPEDITED', 'EXPRESS')),
  -- Pages the book lays out, and the pages printed and billed (the printer's minimum, padded with note pages).
  pages              integer not null check (pages between 1 and 800),
  billed_pages       integer not null check (billed_pages between 32 and 800),
  product            text not null,
  currency           text not null check (currency ~ '^[A-Z]{3}$'),
  unit_minor         bigint not null check (unit_minor >= 0),
  shipping_minor     bigint not null check (shipping_minor >= 0),
  tax_minor          bigint not null check (tax_minor >= 0),
  total_minor        bigint not null check (total_minor > 0),
  -- A sample price from the mock printer, not an offer.
  sample             boolean not null default false,
  mode               text not null check (mode in ('mock', 'sandbox', 'live')),
  payment_provider   text check (payment_provider in ('mock', 'stripe')),
  payment_ref        text,
  payment_status     text,
  captured_minor     bigint not null default 0 check (captured_minor >= 0),
  refunded_minor     bigint not null default 0 check (refunded_minor >= 0),
  print_provider     text not null check (print_provider in ('mock', 'lulu')),
  print_ref          text,
  print_status       text,
  tracking_url       text,
  ship_to            jsonb,
  contact_email      text,
  -- The print-ready PDFs in the private print-files bucket.
  interior_path      text,
  cover_path         text,
  attempts           integer not null default 0,
  last_error         text,
  paid_at            timestamptz,
  claimed_at         timestamptz,
  submitted_at       timestamptz,
  shipped_at         timestamptz,
  final_at           timestamptz,
  address_cleared_at timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists print_orders_user_idx on public.print_orders (user_id, created_at desc);
create index if not exists print_orders_post_idx on public.print_orders (post_id) where post_id is not null;
create index if not exists print_orders_status_idx on public.print_orders (status, updated_at);
-- Printer webhooks find the order by the printer's job id.
create unique index if not exists print_orders_print_ref_idx on public.print_orders (print_provider, print_ref) where print_ref is not null;
create index if not exists print_orders_sweep_idx on public.print_orders (final_at) where ship_to is not null;

alter table public.print_orders enable row level security;

-- The print-ready PDFs (interior and wraparound cover). Private: the printer downloads them through short-lived
-- signed URLs. A separate bucket keeps post-media limited to photos and clips.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('print-files', 'print-files', false, 52428800, array['application/pdf'])
on conflict (id) do nothing;

-- Meta's deauthorize and data-deletion callbacks name the app-scoped Instagram id (the token exchange's user_id),
-- while ig_user_id holds the professional account id. Null for connections made before this column existed.
alter table public.instagram_connections add column if not exists ig_scoped_id text;
create index if not exists instagram_connections_scoped_idx on public.instagram_connections (ig_scoped_id) where ig_scoped_id is not null;
