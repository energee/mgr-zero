-- Only batch/date groups displayed in NEW THIS WEEK spend the email's suggestion
-- pool. Portal dates remain alternatives and still account for the buyer's cart.
drop function private.suggested_order(uuid, uuid);
drop function private.suggested_order(uuid, uuid, jsonb, boolean);
create function private.suggested_order(p_brewery uuid, p_customer uuid, p_cart jsonb, p_alternatives boolean, p_release_ids uuid[] default null)
returns table(release_id uuid, sku_id uuid, qty numeric, last_on date, can_round_up boolean)
language sql stable set search_path = '' as $$
  with recursive c as (
    select sale_channel_id, release_delay_days from public.customers where id = p_customer and brewery_id = p_brewery
  ), cart as (
    select x.sku_id, x.release_id, greatest(x.qty, 0) as qty
    from jsonb_to_recordset(p_cart) x(sku_id uuid, release_id uuid, qty numeric)
    where x.qty > 0
  ), held as (
    -- Every selected date spends its batch's pool, including composed cases.
    select r.batch_id, sum(cart.qty * f.bbl_per_unit) as bbl
    from cart
    join public.releases r on r.id = cart.release_id and r.sku_id = cart.sku_id and r.brewery_id = p_brewery
    join public.skus s on s.id = r.sku_id and s.brewery_id = p_brewery
    join public.format_volumes f on f.id = s.format_id
    group by r.batch_id
  ), lines as (
    -- Imported history carries its real date in shipped_at; created_at is when it was entered.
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
      -- Portal dates are alternatives; email uses null so every date fits together.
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
        -- Lines already on this release are what is being topped up, not habit.
        where l.format_id = s.format_id and l.release_id is distinct from r.id
          and (l.style_id = br.style_id or not exists (
            select 1 from lines m where m.format_id = s.format_id and m.style_id = br.style_id and m.release_id is distinct from r.id))
        order by l.ordered_at desc, l.id desc
        limit 6
      ) w
    ) usual
    where r.open and r.batch_id is not null and usual.qty is not null
      and (p_release_ids is null or r.id = any(p_release_ids))
      and not exists (select 1 from cart where cart.sku_id = r.sku_id)
  ), wanted as (
    -- turn: packages spend the same pool one after another within each alternative.
    select b.*, greatest(least(b.qty - b.mine, b.remaining, floor(round(b.pool_left_bbl / b.bbl_per_unit, 3))), 0) as want,
      row_number() over (partition by b.batch_id, b.alternative order by b.ships_from, b.id) as turn
    from beers b where least(b.qty - b.mine, b.remaining) > 0
  ), fitted as (
    -- left_bbl is what remains after this turn. No pool means null; least() skips it.
    select w.*, w.want as fit, w.pool_left_bbl - w.want * w.bbl_per_unit as left_bbl from wanted w where w.turn = 1
    union all
    select w.*, given.fit, f.left_bbl - given.fit * w.bbl_per_unit
    from fitted f
    join wanted w on w.batch_id = f.batch_id and w.alternative is not distinct from f.alternative and w.turn = f.turn + 1
    cross join lateral (select greatest(least(w.want, floor(round(f.left_bbl / w.bbl_per_unit, 3))), 0) as fit) given
  )
  -- can_round_up promises a whole layer to spare on this release and, after the
  -- cart, a layer of every suggested package in this alternative at once in the pool.
  select f.id, f.sku_id, f.fit, f.last_on,
    f.remaining - f.fit >= coalesce(f.pallet_fit, 0)
      and coalesce(round(f.pool_left_bbl - sum((f.fit + coalesce(f.pallet_fit, 0)) * f.bbl_per_unit) over (partition by f.batch_id, f.alternative), 3) >= 0, true)
  from fitted f
  where f.fit > 0
  order by f.ships_from, f.id;
$$;
revoke all on function private.suggested_order(uuid, uuid, jsonb, boolean, uuid[]) from public, anon, authenticated, service_role;

create or replace function public.release_digest_rows()
returns table(brewery_id uuid, brewery_name text, customer_id uuid, customer_name text, user_id uuid, digest_week date, today date, lift_days integer,
  brand text, package text, release_id uuid, sku_id uuid, ships_from date, orders_close_on date, new_this_week boolean,
  badge text, bbl_per_unit numeric, limit_left_bbl numeric, limit_lifts_on date, suggested_qty numeric, batch_id uuid)
language sql stable security definer set search_path = '' set statement_timeout = '60s' as $$
  with due as materialized (
    select b.id, b.name, b.timezone, b.release_cap_lift_days, t.today, d.day
    from public.breweries b
    cross join lateral (select (now() at time zone b.timezone)::date as today) t
    -- The digest day is today, or was yesterday: a daily run that was missed is made up the next day.
    cross join lateral (select case when b.release_digest_dow = extract(dow from t.today)::int then t.today
                                    when b.release_digest_dow = extract(dow from t.today - 1)::int then t.today - 1 end as day) d
    where d.day is not null and b.closed_at is null
  ), who as materialized (
    select c.id, c.brewery_id, c.name, c.release_delay_days
    from due join public.customers c on c.brewery_id = due.id
    where exists (select 1 from public.customer_users cu where cu.customer_id = c.id)
  ), offers as materialized (
    select who.id as customer_id, r.*, rel.batch_id,
      -- New since the previous digest day, using when this customer's delay ended.
      rel.released_at + make_interval(days => coalesce(who.release_delay_days, 0)) >= (due.day - 7)::timestamp at time zone due.timezone as new_this_week
    from who
    join due on due.id = who.brewery_id
    cross join lateral private.customer_releases(who.id) r
    join public.releases rel on rel.id = r.release_id
    where r.from_batch
  ), fresh as materialized (
    -- Match the email's grouping: one fresh package makes the whole batch/date new.
    select customer_id, batch_id, ships_from
    from offers
    group by customer_id, batch_id, ships_from
    having bool_or(new_this_week) and bool_or(badge <> 'out')
  ), usual as materialized (
    select who.id as customer_id, so.release_id, so.qty
    from who cross join lateral private.suggested_order(who.brewery_id, who.id, '[]'::jsonb, false, array(
      select o.release_id from offers o join fresh f using (customer_id, batch_id, ships_from) where o.customer_id = who.id
    )) so
  )
  -- Keep older offers for the limits-lifting and open-to-everyone sections.
  select due.id, due.name, who.id, who.name, u.id, date_trunc('week', due.day)::date, due.today, due.release_cap_lift_days, br.name, f.name, r.release_id, r.sku_id, r.ships_from, r.orders_close_on,
    r.new_this_week, r.badge, r.bbl_per_unit, r.limit_left_bbl, r.limit_lifts_on, s.qty, r.batch_id
  from due
  join who on who.brewery_id = due.id
  join offers r on r.customer_id = who.id
  join public.customer_users cu on cu.customer_id = who.id
  join auth.users u on u.id = cu.user_id and nullif(btrim(u.email), '') is not null
  join public.skus sk on sk.id = r.sku_id and sk.brewery_id = due.id
  join public.brands br on br.id = sk.brand_id
  join public.formats f on f.id = sk.format_id
  left join usual s on s.customer_id = who.id and s.release_id = r.release_id
  order by who.id, u.id, r.ships_from, br.name, f.name;
$$;
