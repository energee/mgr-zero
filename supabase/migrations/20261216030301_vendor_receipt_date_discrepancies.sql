-- Date evidence remains visible even when a PO cannot contribute a lead time.
-- Keep this independent of the rolling ten eligible completed orders.
create view public.vendor_receipt_date_discrepancies with (security_invoker = true) as
  select distinct po.brewery_id, po.vendor_id
  from public.purchase_orders po
  join public.receipts r on r.po_id = po.id and r.brewery_id = po.brewery_id
  where po.status in ('received', 'partially_received')
    and r.received_on < po.ordered_on;
revoke all on public.vendor_receipt_date_discrepancies from public, anon, authenticated, service_role;
grant select on public.vendor_receipt_date_discrepancies to authenticated;
