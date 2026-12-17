-- Menu needs accepted-sale existence, not a sale-history response per variation.
create index pos_sales_accepted_variation_idx
  on public.pos_sales (brewery_id, external_variation_id)
  where fact_status = 'accepted' and fact_kind = 'sale';
create index pos_catalog_ownership_variation_idx
  on public.pos_catalog_ownership (brewery_id, external_variation_id);

create view public.selling_pos_catalog_variations with (security_invoker = true) as
select v.*
from public.pos_catalog_variations v
where not exists (
  select 1 from public.pos_catalog_ownership o
  where o.brewery_id = v.brewery_id and o.external_variation_id = v.external_variation_id
) and exists (
  select 1 from public.pos_sales s
  where s.brewery_id = v.brewery_id and s.external_variation_id = v.external_variation_id
    and s.fact_status = 'accepted' and s.fact_kind = 'sale'
);
grant select on public.selling_pos_catalog_variations to authenticated;
