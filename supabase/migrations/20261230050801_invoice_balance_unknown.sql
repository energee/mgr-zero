-- Overdue narrows Unpaid before pagination. A missing QuickBooks balance is
-- unknown only if QuickBooks owns it, including a pending push or a prior company.
-- Use the same push facts as invoice_has_unpaid_balance so Warehouse agrees with Sales.
create function public.invoice_balance_unknown(public.invoices)
returns boolean language sql stable security invoker set search_path = '' as $$
  select $1.qbo_balance_cents is null and (
    $1.qbo_invoice_id is not null
    or exists (select 1 from public.invoice_push_facts($1.brewery_id, array[$1.id]))
  );
$$;
revoke all on function public.invoice_balance_unknown(public.invoices) from public, anon, authenticated, service_role;
grant execute on function public.invoice_balance_unknown(public.invoices) to authenticated;
