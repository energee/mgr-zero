-- Drops the storage for two features that were never built (owner decision, 2026-12-25):
-- QuickBooks customer reconciliation (20261012100000) and a recipe's default price group.
-- The unique index on customers' QuickBooks link stays: it guards the live mapping.

-- Nothing in the app writes these, so any value here was entered by hand. Stop rather than lose it.
do $$ begin
  if exists (select 1 from public.qbo_customer_snapshots)
    or exists (select 1 from public.qbo_customer_decisions)
    or exists (select 1 from public.customers
      where coalesce(billing_email, phone, bill_address1, bill_address2, bill_city, bill_state, bill_zip, qbo_sync_token, qbo_sync_state) is not null)
    or exists (select 1 from public.recipes where default_price_group_id is not null) then
    raise exception 'a table or column to be dropped holds data';
  end if;
end $$;

drop table public.qbo_customer_decisions;
drop table public.qbo_customer_snapshots;

alter table public.customers
  drop column billing_email,
  drop column phone,
  drop column bill_address1,
  drop column bill_address2,
  drop column bill_city,
  drop column bill_state,
  drop column bill_zip,
  drop column qbo_sync_token,
  drop column qbo_sync_state;

alter table public.recipes drop column default_price_group_id;
