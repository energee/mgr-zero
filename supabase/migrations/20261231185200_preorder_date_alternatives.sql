-- Pre-order dates are alternatives; email dates must still fit together.
-- Keep history and pool accounting in the existing suggested-order owner.
create function private.suggested_order(p_brewery uuid, p_customer uuid, p_cart jsonb, p_alternatives boolean)
returns table(release_id uuid, sku_id uuid, qty numeric, last_on date, can_round_up boolean)
language sql stable set search_path = '' as $$
  with recursive c as (
    select sale_channel_id, release_delay_days from public.customers where id = p_customer and brewery_id = p_brewery
  ), cart as (
    select x.sku_id, x.release_id, greatest(x.qty, 0) as qty
    from jsonb_to_recordset(p_cart) x(sku_id uuid, release_id uuid, qty numeric)
    where x.qty > 0
  ), held as (
    select r.batch_id, sum(cart.qty * f.bbl_per_unit) as bbl
    from cart
    join public.releases r on r.id = cart.release_id and r.sku_id = cart.sku_id and r.brewery_id = p_brewery
    join public.skus s on s.id = r.sku_id and s.brewery_id = p_brewery
    join public.formats f on f.id = s.format_id
    group by r.batch_id
  ), lines as (
    select ol.id, o.id as order_id, s.format_id, br.style_id, ol.qty_ordered, ol.release_id, coalesce(o.shipped_at, o.created_at) as ordered_at
    from public.orders o
    join public.order_lines ol on ol.order_id = o.id and ol.brewery_id = o.brewery_id
    join public.skus s on s.id = ol.sku_id and s.brewery_id = ol.brewery_id
    join public.brands br on br.id = s.brand_id
    where o.brewery_id = p_brewery and o.customer_id = p_customer and o.kind = 'wholesale'
      and o.status in ('submitted','confirmed','picked','shipped')
      and coalesce(o.shipped_at, o.created_at) >= now() - interval '180 days'
  ), mine as (
    select ol.release_id, sum(ol.qty_ordered) as qty
    from public.order_lines ol join public.orders o on o.id = ol.order_id and o.brewery_id = ol.brewery_id
    where ol.brewery_id = p_brewery and o.customer_id = p_customer and ol.release_id is not null
      and o.status in ('submitted','confirmed','picked','shipped')
    group by 1
  ), beers as (
    select r.id, r.sku_id, r.batch_id, r.ships_from, r.remaining, r.bbl_per_unit,
      case when r.pool_left_bbl is not null then greatest(r.pool_left_bbl - coalesce(held.bbl, 0), 0) end as pool_left_bbl,
      usual.qty, usual.last_on, coalesce(mine.qty, 0) as mine, f.pallet_fit,
      case when p_alternatives then r.ships_from end as alternative
    from private.release_state(p_brewery) r
    join c on r.days_open >= c.release_delay_days
    join public.skus s on s.id = r.sku_id and s.brewery_id = p_brewery
    join public.brands br on br.id = s.brand_id
    join public.formats f on f.id = s.format_id
    join public.sku_prices p on p.sku_id = r.sku_id and p.active and p.sale_channel_id = c.sale_channel_id
    left join mine on mine.release_id = r.id
    left join held on held.batch_id = r.batch_id
    cross join lateral (
      select round(sum(w.qty_ordered * w.weight) / sum(w.weight)) as qty, (max(w.ordered_at) at time zone (select timezone from public.breweries where id = p_brewery))::date as last_on
      from (
        select l.qty_ordered, l.ordered_at, power(0.5, row_number() over (order by l.ordered_at desc, l.id desc) - 1) as weight
        from lines l
        where l.format_id = s.format_id and l.release_id is distinct from r.id
          and (l.style_id = br.style_id or not exists (
            select 1 from lines m where m.format_id = s.format_id and m.style_id = br.style_id and m.release_id is distinct from r.id))
        order by l.ordered_at desc, l.id desc
        limit 6
      ) w
    ) usual
    where r.open and r.batch_id is not null and usual.qty is not null
      and not exists (select 1 from cart where cart.sku_id = r.sku_id)
  ), wanted as (
    select b.*, greatest(least(b.qty - b.mine, b.remaining, floor(round(b.pool_left_bbl / b.bbl_per_unit, 3))), 0) as want,
      row_number() over (partition by b.batch_id, b.alternative order by b.ships_from, b.id) as turn
    from beers b where least(b.qty - b.mine, b.remaining) > 0
  ), fitted as (
    select w.*, w.want as fit, w.pool_left_bbl - w.want * w.bbl_per_unit as left_bbl from wanted w where w.turn = 1
    union all
    select w.*, given.fit, f.left_bbl - given.fit * w.bbl_per_unit
    from fitted f
    join wanted w on w.batch_id = f.batch_id and w.alternative is not distinct from f.alternative and w.turn = f.turn + 1
    cross join lateral (select greatest(least(w.want, floor(round(f.left_bbl / w.bbl_per_unit, 3))), 0) as fit) given
  )
  select f.id, f.sku_id, f.fit, f.last_on,
    f.remaining - f.fit >= coalesce(f.pallet_fit, 0)
      and coalesce(round(f.pool_left_bbl - sum((f.fit + coalesce(f.pallet_fit, 0)) * f.bbl_per_unit) over (partition by f.batch_id, f.alternative), 3) >= 0, true)
  from fitted f
  where f.fit > 0
  order by f.ships_from, f.id;
$$;
revoke all on function private.suggested_order(uuid, uuid, jsonb, boolean) from public, anon, authenticated, service_role;

-- The weekly digest has no cart: all its displayed dates spend one pool.
create or replace function private.suggested_order(p_brewery uuid, p_customer uuid)
returns table(release_id uuid, sku_id uuid, qty numeric, last_on date, can_round_up boolean)
language sql stable set search_path = '' as $$
  select * from private.suggested_order(p_brewery, p_customer, '[]'::jsonb, false);
$$;

drop function public.portal_suggested_order(uuid);
create function public.portal_suggested_order(p_customer uuid, p_cart jsonb default '[]'::jsonb)
returns table(release_id uuid, sku_id uuid, qty numeric, last_on date, can_round_up boolean)
language sql stable security definer set search_path = '' as $$
  select s.release_id, s.sku_id, s.qty, s.last_on, s.can_round_up
  from public.customers c, private.suggested_order(c.brewery_id, c.id, p_cart, true) s
  where c.id = p_customer and c.id in (select public.my_customer_ids());
$$;
revoke all on function public.portal_suggested_order(uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.portal_suggested_order(uuid, jsonb) to authenticated;
