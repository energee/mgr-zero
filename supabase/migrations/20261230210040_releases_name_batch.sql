-- 20261230210040_releases_name_batch.sql: a buyer's limit is per batch, but the
-- rows behind the shop and the weekly email did not say which releases share one,
-- so both told batches apart by ship date (#2787). A batch released under two
-- dates then showed its limit twice. Both functions now also return batch_id
-- (null for a stock release), and a new column needs a drop and create. The rest
-- is the body in 20261119160000 (portal_releases) and 20261230024644
-- (release_digest_rows).
drop function public.portal_releases(uuid);
create function public.portal_releases(p_customer uuid)
returns table(release_id uuid, sku_id uuid, ships_from date, orders_close_on date, badge text, from_batch boolean, bbl_per_unit numeric,
  limit_left_bbl numeric, limit_lifts_on date, lb_per_bbl numeric, batch_id uuid)
language sql stable security definer set search_path = '' as $$
  select r.*, rel.batch_id from private.customer_releases(p_customer) r join public.releases rel on rel.id = r.release_id
  where p_customer in (select public.my_customer_ids());
$$;
revoke all on function public.portal_releases(uuid) from public, anon, authenticated, service_role;
grant execute on function public.portal_releases(uuid) to authenticated;

drop function public.release_digest_rows();
create function public.release_digest_rows()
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
    select who.id as customer_id, r.*
    from who cross join lateral private.customer_releases(who.id) r
    where r.from_batch
  ), usual as materialized (
    select who.id as customer_id, so.release_id, so.qty
    from who cross join lateral private.suggested_order(who.brewery_id, who.id) so
  )
  -- digest_week is the week of the digest day, not of the run: moving the digest day mid-week, or catching up the day after, cannot send a second one.
  select due.id, due.name, who.id, who.name, u.id, date_trunc('week', due.day)::date, due.today, due.release_cap_lift_days, br.name, f.name, r.release_id, r.sku_id, r.ships_from, r.orders_close_on,
    -- New since midnight on the previous digest day, so a late run skips no beer. It counts
    -- from the day the beer opened to this customer, who may see releases some days late.
    rel.released_at + make_interval(days => coalesce(who.release_delay_days, 0)) >= (due.day - 7)::timestamp at time zone due.timezone,
    r.badge, r.bbl_per_unit, r.limit_left_bbl, r.limit_lifts_on, s.qty, rel.batch_id
  from due
  join who on who.brewery_id = due.id
  join offers r on r.customer_id = who.id
  join public.customer_users cu on cu.customer_id = who.id
  join auth.users u on u.id = cu.user_id and nullif(btrim(u.email), '') is not null
  join public.releases rel on rel.id = r.release_id
  join public.skus sk on sk.id = r.sku_id and sk.brewery_id = due.id
  join public.brands br on br.id = sk.brand_id
  join public.formats f on f.id = sk.format_id
  left join usual s on s.customer_id = who.id and s.release_id = r.release_id
  order by who.id, u.id, r.ships_from, br.name, f.name;
$$;
revoke all on function public.release_digest_rows() from public, anon, authenticated, service_role;
grant execute on function public.release_digest_rows() to service_role;
