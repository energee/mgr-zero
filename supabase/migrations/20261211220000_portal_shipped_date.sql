-- Portal shipped date (portal-L317, portal-L318). Buyers could not see when an
-- order shipped: Order history and Order detail read projections without it.
-- Both projections append the existing shipped_at as their last column; nothing
-- is stored. Order history reads orders.shipped_at (portal_order_rows). Order
-- detail reads the shipment's own shipments.shipped_at (portal_shipment_rows).
-- shipments.order_id is unique, so an order has at most one shipment, and
-- both values are written in the same ship transaction.
--
-- A returns-table function cannot gain a column through create or replace, and
-- each view's `select *` was expanded when it was created. So each view and
-- its function are dropped and recreated. The bodies, predicates, comments,
-- grants and security_invoker views are otherwise those of the latest
-- definitions:
--   portal_order_rows     20261119150400_portal_brand_reference.sql
--   portal_shipment_rows  20261008130000_portal_buyer_columns.sql

drop view public.portal_orders;
drop function public.portal_order_rows(uuid);

-- security-definer: justified — no customer SELECT on orders, order_lines or
-- skus; returns only portal columns for my_customer_ids(). ship_tos and
-- order_lines are jsonb because a view has no foreign key PostgREST could
-- embed through.
create function public.portal_order_rows(p_order uuid default null)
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
                     'skus', jsonb_build_object('name', s.name,
                       'brands', jsonb_build_object('id', b.id, 'name', b.name, 'alias', b.alias),
                       'formats', jsonb_build_object('name', f.name))
                   ) order by s.name, l.id)
                   from public.order_lines l join public.skus s on s.id = l.sku_id
                   join public.brands b on b.id = s.brand_id
                   join public.formats f on f.id = s.format_id
                   where l.order_id = o.id), '[]'::jsonb),
         o.shipped_at
  from public.orders o
  where o.customer_id in (select public.my_customer_ids())
    and (p_order is null or o.id = p_order);
$$;
comment on function public.portal_order_rows(uuid) is
  'portal order projection; add only columns a buyer may see (never created_by, locations, sale channel or qty_picked)';
revoke all on function public.portal_order_rows(uuid) from public, anon;
grant execute on function public.portal_order_rows(uuid) to authenticated;

create view public.portal_orders with (security_invoker = true) as
  select * from public.portal_order_rows();
grant select on public.portal_orders to authenticated;

drop view public.portal_shipments;
drop function public.portal_shipment_rows();

-- security-definer: justified — no customer SELECT on shipments.
create function public.portal_shipment_rows()
returns table (id uuid, order_id uuid, invoice_timing text, shipped_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id, s.order_id, s.invoice_timing, s.shipped_at
  from public.shipments s
  join public.orders o on o.id = s.order_id
  where o.customer_id in (select public.my_customer_ids());
$$;
comment on function public.portal_shipment_rows() is
  'portal shipment projection; never add created_by';
revoke all on function public.portal_shipment_rows() from public, anon;
grant execute on function public.portal_shipment_rows() to authenticated;

create view public.portal_shipments with (security_invoker = true) as
  select * from public.portal_shipment_rows();
grant select on public.portal_shipments to authenticated;
