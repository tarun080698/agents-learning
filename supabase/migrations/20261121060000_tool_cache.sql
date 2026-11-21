-- Shared cache for external tool results (Places, Routes, weather, FX). Server-side only.
-- key = tool name + stable JSON of the arguments; rows are read only while expires_at is in the future.
create table if not exists public.tool_cache (
  key        text primary key,
  value      jsonb not null,
  expires_at timestamptz not null
);
create index if not exists tool_cache_expires_idx on public.tool_cache (expires_at);

-- No policies on purpose: only the server (postgres / service role) reads and writes this table.
alter table public.tool_cache enable row level security;
