-- A SKU switched off in Catalog keeps its par, so the par returns when the SKU
-- is switched on again. Until then Beer must not count it as below par (#2878).
-- Otherwise copied from 20261016230500_beer_overview_aggregates.sql.
create or replace function public.get_beer_overview_aggregates(p_brewery uuid)
returns table (taproom_below_par bigint, kegs_out bigint)
language sql stable security invoker set search_path = '' as $$
  select
    (select count(*)
     from public.taproom_pars p
     join public.skus s on s.id = p.sku_id and s.brewery_id = p.brewery_id and s.active
     left join public.on_hand o
       on o.brewery_id = p.brewery_id
       and o.location_id = p.location_id
       and o.sku_id = p.sku_id
     where p.brewery_id = p_brewery and coalesce(o.qty, 0) < p.par_qty),
    (select coalesce(sum(k.qty), 0)
     from public.keg_customer_balances k
     where k.brewery_id = p_brewery);
$$;
