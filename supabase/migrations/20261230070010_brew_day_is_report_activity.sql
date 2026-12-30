-- The Compliance list read "No activity" for a month in which beer was only
-- brewed, though its report shows Beer produced (#2723). That line came after
-- this scan was written. Copied from 20261029123000; only the brew_records read
-- is new. A corrected turn keeps its brew day, so older revisions add no month.
-- A month counts when generate_compliance_report reads a row dated in it.
create or replace function public.list_compliance_active_months(p_brewery uuid, p_start date, p_end date)
returns date[] language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff_read(p_brewery, array['admin','sales']::public.staff_role[]);
  return (
    select coalesce(array_agg(distinct date_trunc('month', a.d::timestamp)::date), '{}')
    from (
      select m.occurred_on as d
      from public.breweries b
      join public.inventory_movements m on m.brewery_id = b.id
        and m.occurred_on between greatest(p_start, coalesce(b.books_opened_on, '-infinity'::date)) and p_end
      where b.id = p_brewery
      union all
      select r.brewed_on
      from public.brew_records r
      where r.brewery_id = p_brewery and r.brewed_on between p_start and p_end
      union all
      select c.d from private.report_cellar_removals(p_brewery, p_start, p_end) c
      union all
      select i.issued_on
      from public.invoice_lines line join public.invoices i on i.id = line.invoice_id and i.brewery_id = line.brewery_id
      left join public.invoice_lines original_line on original_line.id = line.credited_invoice_line_id and original_line.brewery_id = line.brewery_id
      left join public.invoices original_invoice on original_invoice.id = original_line.invoice_id and original_invoice.brewery_id = line.brewery_id
      left join public.shipments shipment on shipment.id = coalesce(i.shipment_id, original_invoice.shipment_id) and shipment.brewery_id = i.brewery_id
      where i.brewery_id = p_brewery and i.issued_on between p_start and p_end and line.kind = 'sku'
        -- an invoice or credit line for a shipment out of the US has no state
        and not exists (select 1 from public.inventory_movements exported
                        where exported.brewery_id = p_brewery and exported.type = 'sale_removal'
                          and exported.ref = shipment.order_id and exported.sku_id = line.sku_id
                          and exported.dest_country is not null)
    ) a);
end $$;
