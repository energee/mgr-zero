-- Build digest candidate arrays once per customer, not by rescanning all offers
-- for each customer. Keep the shared allocator and its release scope unchanged.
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
    -- Group packages first, then build each customer's candidate array once.
    select g.customer_id, array_agg(r.release_id) as release_ids
    from (
      select customer_id, array_agg(release_id) as release_ids
      from offers
      group by customer_id, batch_id, ships_from
      having bool_or(new_this_week) and bool_or(badge <> 'out')
    ) g cross join lateral unnest(g.release_ids) as r(release_id)
    group by g.customer_id
  ), usual as materialized (
    select who.id as customer_id, so.release_id, so.qty
    from who join fresh on fresh.customer_id = who.id
    cross join lateral private.suggested_order(who.brewery_id, who.id, '[]'::jsonb, false, fresh.release_ids) so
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
