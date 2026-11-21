-- Realtime pings for the Studio. The tables are in the supabase_realtime publication and have owner-read
-- policies, but the `authenticated` role held no SELECT privilege on them, so Realtime refused the
-- postgres_changes subscription ("Unable to subscribe to changes with given parameters") and no event was
-- ever delivered: the Studio silently lived on polling.
--
-- The browser only needs to know THAT something changed for a trip (it then refetches the view through the
-- API), so the grant is limited to key columns: the primary key and trip_id. Row visibility stays with the
-- existing RLS policies (owner only). No row content (payloads, agent input/output) becomes readable.
grant select (id, owner_id) on public.trips to authenticated;   -- read by the owner-read policies' subquery
grant select (id, trip_id) on public.cards to authenticated;
grant select (trip_id, slot_id) on public.slots to authenticated;
grant select (id, trip_id) on public.tasks to authenticated;
