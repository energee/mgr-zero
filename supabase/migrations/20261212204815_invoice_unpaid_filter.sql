-- PostgREST computed field: filter balance ownership before history pagination.
-- Reuse the existing totals and Warehouse-safe push facts rather than copying
-- their ledger sums or reading integration-only qbo_pushes directly.
create function public.invoice_has_unpaid_balance(public.invoices)
returns boolean language sql stable security invoker set search_path = '' as $$
  select $1.qbo_balance_cents > 0
    or ($1.qbo_balance_cents is null and $1.paid_at is null and (
      $1.qbo_invoice_id is not null
      or exists (select 1 from public.invoice_totals t
        where t.invoice_id = $1.id and t.brewery_id = $1.brewery_id
          and greatest(coalesce($1.qbo_total_cents, t.subtotal_cents), 0)
            - t.local_paid_cents - t.local_credit_cents > 0)
      or exists (select 1 from public.invoice_push_facts($1.brewery_id, array[$1.id]))
    ));
$$;
revoke all on function public.invoice_has_unpaid_balance(public.invoices) from public, anon, authenticated, service_role;
grant execute on function public.invoice_has_unpaid_balance(public.invoices) to authenticated;
