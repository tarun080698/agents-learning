-- A running task's worker reports in every few seconds. A task whose heartbeat has gone quiet (its worker was
-- killed or restarted) can be claimed again at once instead of waiting out the queue's visibility timeout.
alter table public.tasks add column if not exists heartbeat_at timestamptz;
