-- The credit ledger counts every linked credit, just like create_credit_memo_impl.
-- Only invoices issued at shipment bill the beer later refused at the stop.
create view public.invoice_lines_with_returns with (security_invoker = true) as
select l.*, balance.qty_creditable,
  greatest(0, balance.qty_creditable - coalesce(refusal.outstanding_qty, 0)) as qty_returnable
from public.invoice_lines l
join public.invoices i on i.id = l.invoice_id
cross join lateral (
  select case when i.kind = 'invoice' and l.kind in ('sku', 'keg_deposit') then
    greatest(0, l.qty + coalesce(sum(c.qty), 0)) else 0 end as qty_creditable
  from public.invoice_lines c where c.credited_invoice_line_id = l.id
) balance
left join public.deliveries d on d.shipment_id = i.shipment_id and l.kind = 'sku'
left join public.refused_delivery_returns refusal on refusal.delivery_id = d.id
  and refusal.sku_id = l.sku_id and refusal.invoice_timing = 'now';
revoke all on public.invoice_lines_with_returns from public, anon, authenticated, service_role;
grant select on public.invoice_lines_with_returns to authenticated, service_role;

-- Both ordinary credit entry points must leave the refused beer for the stop's
-- own return, which records provenance and refunds any one-way fee.
create function private.check_ordinary_return(p_invoice uuid, p_lines jsonb) returns void
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.invoices where id = p_invoice for update;
  if exists (
    select 1 from jsonb_array_elements(p_lines) e
    join public.invoice_lines_with_returns l on l.id = (e->>'invoice_line_id')::uuid
    where l.invoice_id = p_invoice and l.qty_returnable < l.qty_creditable
      and (e->>'qty')::numeric > l.qty_returnable
  ) then
    raise exception 'Return exceeds accepted quantity. Use the delivery stop to credit the outstanding refusal.';
  end if;
end $$;
revoke all on function private.check_ordinary_return(uuid,jsonb) from public, anon, authenticated, service_role;

-- Run after authorization and request replay, before writing stock or credit.
do $migration$
declare
  definition text := pg_get_functiondef('public.return_shipment(uuid,jsonb,uuid,text,uuid,uuid,boolean,uuid)'::regprocedure);
  anchor text := 'v_result := private.return_shipment_impl(p_invoice,p_lines,p_location,p_reason);';
begin
  if strpos(definition, anchor) = 0 then raise exception 'return_shipment call changed'; end if;
  execute replace(definition, anchor, $new$if p_refused_delivery is null then
    perform private.check_ordinary_return(p_invoice, p_lines);
  end if;
  $new$ || anchor);

  definition := pg_get_functiondef('public.create_credit_memo(uuid,jsonb,uuid,text,uuid)'::regprocedure);
  anchor := 'v_result := private.create_credit_memo_impl(p_invoice,p_lines,p_location,p_reason);';
  if strpos(definition, anchor) = 0 then raise exception 'create_credit_memo call changed'; end if;
  execute replace(definition, anchor, $new$perform private.check_ordinary_return(p_invoice, p_lines);
  $new$ || anchor);
end $migration$;

-- The opposite ordering matters too: a driver cannot refuse units already
-- credited. Use the same order/invoice lock order as refused returns. NO KEY
-- UPDATE lets an ordinary return holding the invoice insert its order event.
do $migration$
declare
  definition text := pg_get_functiondef('public.confirm_delivery(uuid,text,uuid,jsonb,text,text,boolean)'::regprocedure);
  lock_order text := 'select * into o from public.orders where id=sh.order_id for update;';
  refusal text := 'update public.order_lines set qty_refused=v_qty where id=ol.id;';
begin
  if strpos(definition, lock_order) = 0 or strpos(definition, refusal) = 0 then
    raise exception 'confirm_delivery refusal guard changed';
  end if;
  definition := replace(definition, lock_order, $new$select * into o from public.orders where id=sh.order_id for no key update;
    if sh.invoice_timing = 'now' and jsonb_array_length(p_refused) > 0 then
      select id into v_invoice from public.invoices where shipment_id = sh.id for update;
    end if;$new$);
  execute replace(definition, refusal, $new$if exists (
        select 1 from public.invoice_lines_with_returns l
        where l.invoice_id = v_invoice and l.kind = 'sku' and l.sku_id = ol.sku_id and l.qty_creditable < v_qty
      ) then raise exception 'Cannot refuse units already credited on the invoice'; end if;
      $new$ || refusal);
end $migration$;
