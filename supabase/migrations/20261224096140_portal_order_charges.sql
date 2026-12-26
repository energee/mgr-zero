-- A buyer agreed to keg deposits and one-way keg fees on Review, but the placed
-- order showed beer only, so its total was lower than the one they agreed to.
-- Each line now carries its own frozen charges: the one-way keg fee, and its
-- deposit's name and price. A line has at most one deposit (unique
-- order_line_id). Charge quantities follow the line's own quantity, as invoices
-- do. Once an invoice exists it decides the one-way fee: a recorded historical
-- order has the fee on its line, but its invoice never billed one. A line the
-- buyer refused in full keeps its fee, since an invoice may leave that line out.
-- Copied from 20261211220000_portal_shipped_date.sql; only those three keys
-- and their join are new, and the signature, view and grants stay as they are.

-- security-definer: justified — no customer SELECT on orders, order_lines,
-- order_deposit_lines or skus; returns only portal columns for my_customer_ids().
create or replace function public.portal_order_rows(p_order uuid default null)
returns table (
  id uuid, brewery_id uuid, customer_id uuid, order_no bigint, status public.order_status,
  ship_to_id uuid, requested_ship_date date, po_number text, note text, created_at timestamptz,
  ship_tos jsonb, order_lines jsonb, shipped_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select o.id, o.brewery_id, o.customer_id, o.order_no, o.status, o.ship_to_id,
         o.requested_ship_date, o.po_number, o.note, o.created_at,
         (select jsonb_build_object('label', t.label, 'country', t.country, 'city', t.city, 'state', t.state)
          from public.ship_tos t where t.id = o.ship_to_id),
         coalesce((select jsonb_agg(jsonb_build_object(
                     'id', l.id, 'sku_id', l.sku_id, 'qty_ordered', l.qty_ordered,
                     'qty_shipped', l.qty_shipped, 'qty_refused', l.qty_refused,
                     'short_reason', l.short_reason, 'unit_price_cents', l.unit_price_cents,
                     'release_id', l.release_id,
                     'one_way_fee_cents', (select l.one_way_fee_cents where l.one_way_fee_cents is not null and not exists (
                       select 1 from public.shipments sh
                       join public.invoices i on i.shipment_id = sh.id and i.kind = 'invoice'
                       where sh.order_id = o.id and l.qty_shipped > l.qty_refused and not exists (
                         select 1 from public.invoice_lines il
                         where il.invoice_id = i.id and il.order_line_id = l.id and il.kind = 'one_way_keg_fee'))),
                     'deposit_name', d.description, 'deposit_cents', d.unit_price_cents,
                     'skus', jsonb_build_object('name', s.name,
                       'brands', jsonb_build_object('id', b.id, 'name', b.name, 'alias', b.alias),
                       'formats', jsonb_build_object('name', f.name))
                   ) order by s.name, l.id)
                   from public.order_lines l join public.skus s on s.id = l.sku_id
                   join public.brands b on b.id = s.brand_id
                   join public.formats f on f.id = s.format_id
                   left join public.order_deposit_lines d on d.order_line_id = l.id
                   where l.order_id = o.id), '[]'::jsonb),
         o.shipped_at
  from public.orders o
  where o.customer_id in (select public.my_customer_ids())
    and (p_order is null or o.id = p_order);
$$;
