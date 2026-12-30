-- Closed invoices need physical recovery, never another credit. Keep refusal
-- provenance across a partial credit followed by a stock-only check-in.
create or replace view public.refused_delivery_returns with (security_invoker=true) as
select d.brewery_id,d.id delivery_id,d.route_id,sh.invoice_timing,o.id order_id,o.order_no,
  o.customer_id,c.name customer_name,l.id order_line_id,l.sku_id,s.name sku_name,l.qty_refused,
  greatest(0,l.qty_refused-coalesce((select sum(r.qty) from public.inventory_movements r
    join public.inventory_movements original on original.id=r.source_movement_id
    where original.ref=o.id and original.sku_id=l.sku_id and original.type='sale_removal' and r.type='return_in'
      and (r.ref=d.id or exists (select 1 from public.invoices cm where cm.id=r.ref and cm.refused_delivery_id=d.id))),0)) outstanding_qty,
  sh.invoice_timing='now' and exists (
    select 1 from public.invoices i where i.shipment_id=sh.id and i.kind='invoice'
      and i.written_off_at is null and i.qbo_remote_state='live') needs_credit
from public.deliveries d join public.shipments sh on sh.id=d.shipment_id
join public.orders o on o.id=sh.order_id join public.customers c on c.id=o.customer_id
join public.order_lines l on l.order_id=o.id join public.skus s on s.id=l.sku_id
where l.qty_refused>0;

-- Retain the latest quantity, shell, loss, idempotency and lock rules.
do $migration$
declare
  definition text := pg_get_functiondef('public.check_in_refused_return(uuid,uuid,jsonb,uuid)'::regprocedure);
  old_guard text := $old$  if sh.id is null or sh.invoice_timing<>'on_delivery' then raise exception 'use Return and credit for an invoice-now shipment'; end if;$old$;
  invoice_lock text := $old$  perform 1 from public.invoices where shipment_id=sh.id and kind='invoice' for update;$old$;
begin
  if strpos(definition,old_guard)=0 or strpos(definition,invoice_lock)=0 then
    raise exception 'refused check-in guards did not match the expected definition';
  end if;
  definition := replace(definition,old_guard,$new$  if sh.id is null then raise exception 'shipment not found'; end if;$new$);
  definition := replace(definition,invoice_lock,invoice_lock || $new$
  if exists(select 1 from public.refused_delivery_returns where delivery_id=d.id and needs_credit) then
    raise exception 'use Return and credit while the invoice is live and not written off';
  end if;$new$);
  execute definition;
end $migration$;

-- Preserve every other Today branch, including production-due work.
do $migration$
declare
  definition text := pg_get_viewdef('private.today_candidates'::regclass,true);
  old_predicate text := 'r.invoice_timing = ''now''::text';
begin
  if strpos(definition,old_predicate)=0 then
    raise exception 'Today refusal predicate did not match the expected definition';
  end if;
  definition := replace(definition,old_predicate,'r.needs_credit');
  definition := replace(definition,'r.invoice_timing','r.needs_credit');
  definition := replace(definition,'i.shipment_id = d.shipment_id','i.shipment_id = d.shipment_id AND i.kind::text = ''invoice''');
  execute 'create or replace view private.today_candidates with (security_invoker=true) as ' || definition;
end $migration$;
