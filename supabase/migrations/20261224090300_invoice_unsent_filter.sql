-- PostgREST computed field for list_invoices({ status: "unsent" }), like invoice_has_unpaid_balance.
-- True when this document, or the sale a credit memo credits, has an unvoided payment recorded in MGR.
-- start_qbo_push refuses a new push of exactly these.
-- Two exists, not one with "or": each then looks payments up by (brewery_id, invoice_id) instead of
-- reading every payment for every invoice.
create function public.invoice_has_mgr_payment(public.invoices)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
      select 1 from public.invoice_payments p
      where p.brewery_id = $1.brewery_id and p.invoice_id = $1.id
        and not exists (select 1 from public.invoice_payment_voids v
          where v.payment_id = p.id and v.brewery_id = p.brewery_id))
    or exists (
      select 1 from public.invoice_lines credit
      join public.invoice_lines original
        on original.id = credit.credited_invoice_line_id and original.brewery_id = credit.brewery_id
      join public.invoice_payments p on p.invoice_id = original.invoice_id and p.brewery_id = original.brewery_id
      where credit.invoice_id = $1.id and credit.brewery_id = $1.brewery_id
        and not exists (select 1 from public.invoice_payment_voids v
          where v.payment_id = p.id and v.brewery_id = p.brewery_id));
$$;
revoke all on function public.invoice_has_mgr_payment(public.invoices) from public, anon, authenticated, service_role;
grant execute on function public.invoice_has_mgr_payment(public.invoices) to authenticated;

-- A push also fails for reasons that are not a mapping: QuickBooks rejects it, for example for a
-- closed period, or MGR stops it at the sales tax check before sending.
-- Only this message changes in start_qbo_push.
do $migration$
declare
  definition text := pg_get_functiondef('public.start_qbo_push(uuid,uuid,text,uuid,jsonb,boolean)'::regprocedure);
  mapping_only text := 'choose corrected after fixing the QuickBooks mapping';
begin
  if strpos(definition, mapping_only) = 0 then
    raise exception 'start_qbo_push rejection message changed';
  end if;
  execute replace(definition, mapping_only, 'The last push failed; choose corrected after fixing the cause');
end $migration$;
