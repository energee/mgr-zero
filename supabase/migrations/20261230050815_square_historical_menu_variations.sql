-- Historical MGR variations are not external mapping work, even after ownership moves.
create function public.pos_variation_was_published(
  p_brewery uuid, p_connection uuid, p_item text, p_variation text
) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_brewery in (
    select public.my_staff_brewery_ids(array['admin','warehouse']::public.staff_role[])
  ) and exists (
    select 1 from private.square_publication_events e
    where e.brewery_id = p_brewery and e.connection_id = p_connection
      and e.external_item_id = p_item and e.external_variation_id = p_variation
  );
$$;
revoke all on function public.pos_variation_was_published(uuid,uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.pos_variation_was_published(uuid,uuid,text,text) to authenticated;

create or replace view public.selling_pos_catalog_variations with (security_invoker = true) as
select v.*
from public.pos_catalog_variations v
where not exists (
  select 1 from public.pos_catalog_ownership o
  where o.brewery_id = v.brewery_id and o.external_variation_id = v.external_variation_id
) and exists (
  select 1 from public.pos_sales s
  where s.brewery_id = v.brewery_id and s.external_variation_id = v.external_variation_id
    and s.fact_status = 'accepted' and s.fact_kind = 'sale'
) and not public.pos_variation_was_published(
  v.brewery_id, v.connection_id, v.external_item_id, v.external_variation_id
);
