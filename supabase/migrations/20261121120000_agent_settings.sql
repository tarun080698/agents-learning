-- Per-agent model settings, edited on the /admin page and read by the worker.
-- No row for an agent = code default (Haiku). Opus is not allowed here.
create table if not exists public.agent_settings (
  agent      text primary key,
  model      text check (model in ('claude-haiku-5-5', 'claude-sonnet-5-5')),
  effort     text check (effort in ('low', 'medium', 'high')),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.agent_settings enable row level security; -- no policies: server only
