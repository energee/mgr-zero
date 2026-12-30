-- 20261230024745_release_state_packaged_once.sql: the portal's shop page works
-- out the state of every release a brewery ever made, several times. For each
-- release it called private.batch_packaged, which reads every packaging run, so
-- the work grew as releases times runs (#2800). The packaged batches are now
-- found once, as a set. The rest of the body is the one in
-- 20261119160000_release_pool_ceilings.sql, and the rows it returns are the same.
create or replace function private.release_state(p_brewery uuid)
returns table(id uuid, batch_id uuid, sku_id uuid, qty numeric, ships_from date, orders_close_on date, released_at timestamptz, withdrawn_at timestamptz,
  ready_on date, packaged boolean, cancelled boolean, open boolean, confirmed numeric, preordered numeric, remaining numeric, stock_claim numeric, days_open integer,
  bbl_per_unit numeric, pool_bbl numeric, pool_left_bbl numeric)
language sql stable set search_path = '' as $$
  -- Every batch an uncancelled run draws on, by naming it or through its tank: the rule private.batch_packaged answers for one batch.
  with packaged_batches as (
    select r.batch_id from public.packaging_runs r
      where r.brewery_id = p_brewery and r.cancelled_at is null and r.batch_id is not null
    union
    select o.batch_id from public.packaging_runs r
      join public.vessel_occupancies o on o.id = r.occupancy_id and o.brewery_id = r.brewery_id
      where r.brewery_id = p_brewery and r.cancelled_at is null
  ), brewery as (
    select (now() at time zone timezone)::date as today, timezone, days_to_package from public.breweries where id = p_brewery
  ), counted as (
    select ol.release_id,
      coalesce(sum(case when o.status = 'shipped' then coalesce(ol.qty_shipped, ol.qty_ordered) else ol.qty_ordered end)
        filter (where o.status in ('confirmed','picked','shipped')), 0) as confirmed,
      coalesce(sum(ol.qty_ordered) filter (where o.status = 'submitted'), 0) as preordered
    from public.order_lines ol
    join public.orders o on o.id = ol.order_id and o.brewery_id = ol.brewery_id
    where ol.brewery_id = p_brewery and ol.release_id is not null
    group by 1
  ), base as (
    select r.id, r.batch_id, r.sku_id, r.qty, r.ships_from, r.orders_close_on, r.released_at, r.withdrawn_at,
      coalesce(c.confirmed, 0) as confirmed, coalesce(c.preordered, 0) as preordered,
      private.batch_ready_on(b.brewed_on, b.planned_on, br.days_to_package) as ready_on,
      r.batch_id is not null and r.batch_id in (select p.batch_id from packaged_batches p) as packaged,
      coalesce(b.cancelled_at is not null, false) as cancelled,
      r.withdrawn_at is null and (r.orders_close_on is null or r.orders_close_on >= br.today)
        and (r.batch_id is null or (b.cancelled_at is null and b.closed_at is null)) as dated_open,
      br.today - (r.released_at at time zone br.timezone)::date as days_open,
      fv.bbl_per_unit, b.wholesale_bbl as pool_bbl
    from public.releases r
    cross join brewery br
    join public.skus s on s.id = r.sku_id and s.brewery_id = r.brewery_id
    left join public.format_volumes fv on fv.id = s.format_id
    left join counted c on c.release_id = r.id
    left join public.batches b on b.id = r.batch_id and b.brewery_id = r.brewery_id
    where r.brewery_id = p_brewery
  ), pooled as (
    select base.*, pool_bbl - sum((confirmed + preordered) * bbl_per_unit) over (partition by batch_id) as pool_left_bbl from base
  )
  select id, batch_id, sku_id, qty, ships_from, orders_close_on, released_at, withdrawn_at, ready_on,
    packaged, cancelled, dated_open and not packaged as open, confirmed, preordered,
    -- least() skips a null: a release with no limit of its own follows the pool, and one without a pool its own limit.
    greatest(coalesce(least(qty - confirmed - preordered,
      case when pool_bbl is not null then floor(greatest(pool_left_bbl, 0) / nullif(bbl_per_unit, 0)) end), 0), 0) as remaining,
    case
      when batch_id is not null then case when packaged then preordered else 0 end
      when dated_open then greatest(qty - confirmed, preordered)
      else preordered
    end as stock_claim,
    -- Below zero when the pool was lowered under what is already ordered: Confirm order flags it.
    days_open, bbl_per_unit, pool_bbl, pool_left_bbl
  from pooled;
$$;

comment on function private.batch_packaged(uuid, uuid) is
  'Whether an uncancelled packaging run draws on this one batch. private.release_state finds the same batches as a set, and the projected_batch_packaging_units and release_batch_skus views repeat the rule: change all four together.';
