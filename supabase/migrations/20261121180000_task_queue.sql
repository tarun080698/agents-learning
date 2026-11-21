-- Which queue a task was put on. A worker that starts up re-queues only the stale tasks of its own queue, so a mock or
-- end-to-end worker and the real worker never adopt each other's work. Null (tasks from before this column) counts as
-- the default queue.
alter table public.tasks add column if not exists queue text;
