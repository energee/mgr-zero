-- #2710: two planned runs each compared their need with the whole stock, so
-- both looked covered by the same trays. Open runs now take stock in the order
-- Packaging lists them, planned date then id. A run is short by what is missing
-- after the runs before it, and never by more than its own need.
-- Copied from: 20260928100000_packaging_actuals.sql; the columns are the same,
-- so create or replace keeps the grants and label_needs, which reads `required`.
create or replace view public.packaging_run_requirements with (security_invoker = true) as
with needs as (
  select r.id as run_id, r.brewery_id, r.planned_on, (p->>'materialId')::uuid as material_id, (p->>'qty')::numeric as required
  from public.packaging_runs r
  cross join lateral jsonb_array_elements(public.packaging_material_plan(r.brewery_id,
    (select coalesce(jsonb_agg(jsonb_build_object('sku_id', o.sku_id, 'qty_planned', o.qty_planned) order by o.sku_id), '[]'::jsonb)
     from public.packaging_run_outputs o where o.run_id = r.id))) p
  where r.closed_at is null and r.cancelled_at is null
)
select n.run_id, n.brewery_id, n.material_id, n.required,
  coalesce(oh.qty, 0) as on_hand, coalesce(oo.qty, 0) as on_order,
  least(n.required,
    sum(n.required) over (partition by n.brewery_id, n.material_id order by n.planned_on, n.run_id)
      - coalesce(oh.qty, 0) - coalesce(oo.qty, 0)) as short
from needs n
left join public.material_on_hand oh on oh.material_id = n.material_id
left join public.material_on_order oo on oo.material_id = n.material_id;
