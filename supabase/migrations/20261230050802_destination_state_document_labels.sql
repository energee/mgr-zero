-- Copied from 20261216030500_reporting_integrity.sql. Only source labels are
-- added: movement dates, destinations, amounts and counted rows stay unchanged.
drop function private.destination_state_facts(uuid, date, date);
create function private.destination_state_facts(p_brewery uuid, p_start date, p_end date)
returns table(state text, kind text, event_date date, source_id uuid, original_source_id uuid,
  volume_bbl numeric, sales_cents bigint, source_status text, tax_treatment text,
  document text, customer text)
language sql stable security definer set search_path = '' as $$
  with r as materialized (select * from private.report_movements(p_brewery, p_end)),
  shipped_state as (
    select ref as order_id, sku_id, case when count(distinct dest_state) = 1 then min(dest_state) end as state,
      bool_or(dest_country is not null) as has_country
    from public.inventory_movements
    where brewery_id = p_brewery and type = 'sale_removal' and ref is not null
    group by ref, sku_id)
  select coalesce(m.dest_state, original.dest_state, 'Unassigned'), m.type::text, m.d, m.id, m.original_id,
    -m.bbl, 0::bigint, 'posted'::text, m.tax_treatment::text,
    private.doc_no('ORD', o.order_no), c.name
  from r m left join public.inventory_movements original on original.id = m.original_id and original.brewery_id = p_brewery
  left join public.inventory_movements source on source.id = m.id and source.brewery_id = p_brewery
  left join public.orders o on o.id = coalesce(source.ref, original.ref) and o.brewery_id = p_brewery
  left join public.customers c on c.id = o.customer_id and c.brewery_id = p_brewery
  where m.d >= p_start
    and (m.dest_state is not null or m.type in ('return_in', 'adjustment') or original.dest_state is not null)
    and original.dest_country is null
  union all
  select a.dest_state, 'cellar_' || a.removal_class, a.d, a.id, null::uuid, -a.bbl, 0::bigint, 'posted'::text, a.tax_treatment,
    null::text, null::text
  from private.report_cellar_removals(p_brewery, p_start, p_end) a
  where a.dest_state is not null
  union all
  select coalesce(destination.state, 'Unassigned'), i.kind::text, i.issued_on,
    line.id, line.credited_invoice_line_id, 0::numeric,
    case when i.qbo_remote_state = 'live' then line.amount_cents::bigint else 0::bigint end,
    i.qbo_remote_state::text, null::text,
    private.doc_no(case when i.kind = 'credit_memo' then 'CM' else 'INV' end, i.invoice_no), c.name
  from public.invoice_lines line join public.invoices i on i.id = line.invoice_id and i.brewery_id = line.brewery_id
  left join public.invoice_lines original_line on original_line.id = line.credited_invoice_line_id and original_line.brewery_id = line.brewery_id
  left join public.invoices original_invoice on original_invoice.id = original_line.invoice_id and original_invoice.brewery_id = line.brewery_id
  left join public.shipments shipment on shipment.id = coalesce(i.shipment_id, original_invoice.shipment_id) and shipment.brewery_id = i.brewery_id
  left join shipped_state destination on destination.order_id = shipment.order_id and destination.sku_id = line.sku_id
  left join public.customers c on c.id = i.customer_id and c.brewery_id = i.brewery_id
  where i.brewery_id = p_brewery and i.issued_on between p_start and p_end and line.kind = 'sku'
    and not coalesce(destination.has_country, false);
$$;
revoke all on function private.destination_state_facts(uuid,date,date) from public, anon, authenticated, service_role;

-- Retain the labels with the same supporting facts when a new snapshot is filed.
-- Patch only JSON serialization so all later report and filing rules survive.
do $$
declare
  definition text := pg_get_functiondef('private.generate_compliance_report(uuid,text,date,date)'::regprocedure);
  old_text text := $old$'salesCents', sales_cents, 'sourceStatus', source_status)$old$;
  new_text text := $new$'salesCents', sales_cents, 'sourceStatus', source_status, 'document', document, 'customer', customer)$new$;
begin
  if strpos(definition, old_text) = 0 then raise exception 'state fact serialization not found'; end if;
  execute replace(definition, old_text, new_text);
end $$;
