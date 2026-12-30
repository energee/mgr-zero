-- 20261230210040_portal_releases_name_batch.sql: a buyer's limit is per batch, but
-- portal_releases did not say which releases share one, so the shop told batches
-- apart by ship date (#2787). A batch released under two dates then showed its
-- limit twice. It now returns batch_id, null for a stock release; the rest is the
-- body in 20261230024644 (a new column needs a drop and create).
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
