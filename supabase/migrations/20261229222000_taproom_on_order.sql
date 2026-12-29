-- Taproom may see how much beer is on its way to its taproom (#2525), but
-- still no orders, order lines or customers. This gives Taproom one quantity
-- per SKU and taproom, and nothing that identifies an order.
-- It counts what Replenishment calls On order (replenishment_suggestions in
-- lib/commands/orders.ts). tests/commands-orders.test.ts compares the two.
create function public.taproom_on_order(p_brewery uuid)
returns table(location_id uuid, sku_id uuid, qty numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff_read(p_brewery, array['taproom']::public.staff_role[]);
  return query
    -- A picked line brings its count, less any beer to put back after it was
    -- lowered. least() skips the null count of a line not picked yet.
    select o.to_location_id, line.sku_id, sum(least(line.qty_picked, line.qty_ordered))
    from public.orders o
    join public.locations taproom on taproom.id = o.to_location_id and taproom.brewery_id = o.brewery_id
    join public.order_lines line on line.order_id = o.id and line.brewery_id = o.brewery_id
    where o.brewery_id = p_brewery and o.kind = 'taproom_transfer'
      and o.status in ('submitted', 'confirmed', 'picked')
      and 'taproom' = any(taproom.uses)
    group by o.to_location_id, line.sku_id
    having sum(least(line.qty_picked, line.qty_ordered)) > 0;
end $$;
revoke all on function public.taproom_on_order(uuid) from public, anon, authenticated, service_role;
grant execute on function public.taproom_on_order(uuid) to authenticated;
