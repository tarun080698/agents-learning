-- Deleting an account clears several "on delete set null" keys on one commerce row in one statement: a commission
-- loses its traveler, their copied trip and their click together. Postgres re-checks the row's other keys after each
-- clear, and an immediate check finds the half-cleared row still pointing at a click that is being deleted, so the
-- whole account deletion fails. Checking these keys at commit instead lets the deletion finish; the clears themselves
-- still run straight away. Only the check timing changes: no data, no new index, nothing a client sees.
alter table public.commerce_links alter constraint commerce_links_post_id_fkey deferrable initially deferred;
alter table public.commerce_links alter constraint commerce_links_credit_user_id_fkey deferrable initially deferred;
alter table public.commerce_links alter constraint commerce_links_source_trip_id_fkey deferrable initially deferred;
alter table public.commerce_links alter constraint commerce_links_fork_trip_id_fkey deferrable initially deferred;
alter table public.commerce_clicks alter constraint commerce_clicks_viewer_id_fkey deferrable initially deferred;
alter table public.orders alter constraint orders_trip_id_fkey deferrable initially deferred;
alter table public.orders alter constraint orders_user_id_fkey deferrable initially deferred;
alter table public.orders alter constraint orders_source_trip_id_fkey deferrable initially deferred;
alter table public.orders alter constraint orders_credit_user_id_fkey deferrable initially deferred;
alter table public.commissions alter constraint commissions_click_id_fkey deferrable initially deferred;
alter table public.commissions alter constraint commissions_order_item_id_fkey deferrable initially deferred;
alter table public.commissions alter constraint commissions_trip_id_fkey deferrable initially deferred;
alter table public.commissions alter constraint commissions_traveler_id_fkey deferrable initially deferred;
alter table public.commissions alter constraint commissions_credit_user_id_fkey deferrable initially deferred;
alter table public.wallet_entries alter constraint wallet_entries_trip_id_fkey deferrable initially deferred;
