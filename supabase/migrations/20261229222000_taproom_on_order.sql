-- Taproom may see how much beer is on its way to its taproom (#2525), but
-- still no orders, stock transfers or customers. This gives Taproom one
-- quantity per SKU and taproom, and nothing that identifies an order or a
-- transfer.
-- It counts what Replenishment calls On order (replenishment_suggestions in
-- lib/commands/orders.ts). tests/commands-orders.test.ts compares the two.
create function public.taproom_on_order(p_brewery uuid)
returns table(location_id uuid, sku_id uuid, qty numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff_read(p_brewery, array['taproom']::public.staff_role[]);
  return query
    select taproom.id, coming.sku_id, sum(coming.qty)
    from (
      -- A picked order line brings its count, less any beer to put back after
      -- it was lowered. least() skips the null count of a line not picked yet.
      select o.to_location_id, line.sku_id, least(line.qty_picked, line.qty_ordered) as qty
      from public.orders o
      join public.order_lines line on line.order_id = o.id and line.brewery_id = o.brewery_id
      where o.brewery_id = p_brewery and o.kind = 'taproom_transfer'
        and o.status in ('submitted', 'confirmed', 'picked')
      union all
      -- A picked transfer brings nothing on a line left out of the pick, and
      -- no more than was requested, because no more can be received.
      select t.to_location_id, line.sku_id,
        case t.status when 'submitted' then line.qty else least(coalesce(line.qty_picked, 0), line.qty) end
      from public.stock_transfers t
      join public.stock_transfer_lines line on line.transfer_id = t.id and line.brewery_id = t.brewery_id
      where t.brewery_id = p_brewery and t.status in ('submitted', 'picked', 'in_transit')
        and line.sku_id is not null
    ) coming
    join public.locations taproom on taproom.id = coming.to_location_id and taproom.brewery_id = p_brewery
    where 'taproom' = any(taproom.uses)
    group by taproom.id, coming.sku_id
    having sum(coming.qty) > 0;
end $$;
revoke all on function public.taproom_on_order(uuid) from public, anon, authenticated, service_role;
grant execute on function public.taproom_on_order(uuid) to authenticated;
