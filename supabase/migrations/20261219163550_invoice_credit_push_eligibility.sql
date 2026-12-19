-- A linked credit's pending or successful push blocks record_invoice_payment,
-- not the sale's local balance or write-off. Include earlier companies and
-- deleted credits, just like the payment guard. Warehouse cannot read qbo_pushes.
create function public.has_qbo_credit_push(public.invoices)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.invoice_lines original
    join public.invoice_lines credit on credit.credited_invoice_line_id = original.id
      and credit.brewery_id = original.brewery_id
    where original.invoice_id = $1.id and original.brewery_id = $1.brewery_id
      and exists (select 1 from public.invoice_push_facts(credit.brewery_id, array[credit.invoice_id]))
  );
$$;
revoke all on function public.has_qbo_credit_push(public.invoices) from public, anon, authenticated, service_role;
grant execute on function public.has_qbo_credit_push(public.invoices) to authenticated;
