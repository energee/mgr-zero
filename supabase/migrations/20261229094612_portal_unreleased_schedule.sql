-- Match the catalog's buyer-visible offers to batches before collapsing weeks.
-- A stock release has no batch; another plan in the same week still counts.
create or replace function public.portal_schedule_rows()
returns table (brewery_id uuid, brand_id uuid, brand_name text, planned_week date, listed boolean)
language sql stable security definer set search_path = '' as $$
  with buyers as (
    select id, brewery_id, sale_channel_id from public.customers
    where id in (select public.my_customer_ids())
  ), open_batches as materialized (
    select c.id as customer_id, r.batch_id
    from buyers c
    cross join lateral private.customer_releases(c.id) offer
    join public.releases r on r.id = offer.release_id and r.brewery_id = c.brewery_id
    where r.batch_id is not null
  )
  select distinct b.brewery_id, b.intended_brand_id, br.name, date_trunc('week', b.planned_on::timestamp)::date,
         exists (select 1 from public.sku_prices p
                 where p.brewery_id = b.brewery_id and p.brand_name = br.name and p.active
                   and p.sale_channel_id = c.sale_channel_id)
  from buyers c
  join public.batches b on b.brewery_id = c.brewery_id and b.brewed_on is null and b.cancelled_at is null
    and b.planned_on >= date_trunc('week', private.brewery_today(c.brewery_id)::timestamp)::date
  join public.brands br on br.id = b.intended_brand_id and br.brewery_id = b.brewery_id
  where not exists (select 1 from open_batches o where o.customer_id = c.id and o.batch_id = b.id);
$$;
