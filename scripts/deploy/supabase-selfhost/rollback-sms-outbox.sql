-- Rolls back supabase/migrations/20261130090000_sms_outbox.sql and
-- 20261130120000_sms_payment_link.sql.
-- Removes the triggers first so orders and payments stop queueing, then the queue itself.
-- Queued and sent message history in sms_outbox is deleted.
--
-- Apply (user runs with `!`):
--   ssh root@HOST "docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f -" \
--     < scripts/deploy/supabase-selfhost/rollback-sms-outbox.sql

begin;

drop trigger if exists trg_customer_order_history_queue_sms on public.customer_order_status_history;
drop trigger if exists trg_payment_transactions_queue_sms on public.payment_transactions;
do $$
begin
  if to_regclass('public.payment_links') is not null then
    drop trigger if exists trg_payment_links_queue_sms on public.payment_links;
  end if;
end;
$$;
drop function if exists public.queue_sms_for_payment_link();
drop function if exists public.queue_sms_for_order_status();
drop function if exists public.queue_sms_for_payment();
drop function if exists public.claim_sms_outbox(integer);
drop table if exists public.sms_outbox;

commit;
