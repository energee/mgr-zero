-- Keep the entered base amount and its original volume together across resizes.
-- A rate entered directly has no basis. A new brew plan snapshots the whole row.
alter table public.recipe_ingredients add column basis jsonb,
  add constraint recipe_ingredient_basis check (basis is null or (
    jsonb_typeof(basis->'qty') = 'number' and jsonb_typeof(basis->'bbl') = 'number'
    and (basis->>'qty')::numeric between 0.0001 and 9999999999.9999
    and (basis->>'qty')::numeric = round((basis->>'qty')::numeric, 4)
    and (basis->>'bbl')::numeric between 0.001 and 9999999.999
    and (basis->>'bbl')::numeric = round((basis->>'bbl')::numeric, 3)
    and round((basis->>'qty')::numeric / (basis->>'bbl')::numeric, 6) = per_bbl_qty
  ) is true);

-- Only recover a legacy pack count if it reproduces the saved rate at the
-- version's own size. Never infer from a scheduled batch or from a shortage.
with candidates as (
  select i.id, v.batch_bbl as bbl,
    round(i.per_bbl_qty * v.batch_bbl / m.purchase_uom_factor) * m.purchase_uom_factor as qty
  from public.recipe_ingredients i
  join public.recipe_versions v on v.id = i.recipe_version_id
  join public.materials m on m.id = i.material_id
  where v.batch_bbl is not null and (m.purchase_uom_factor <> 1 or m.pack_name is not null)
)
update public.recipe_ingredients i set basis = jsonb_build_object('qty', c.qty, 'bbl', c.bbl)
from candidates c where i.id = c.id and c.qty between 0.0001 and 9999999999.9999
  and round(c.qty / c.bbl, 6) = i.per_bbl_qty;

-- Extend only the ingredient insert; the existing request fingerprint already
-- includes the entire ingredients array. Preserve the live view's other demand.
do $migration$
declare
  save_sql text := pg_get_functiondef('public.create_recipe_version'::regproc);
  demand_sql text := pg_get_viewdef('public.material_requirements'::regclass, true);
  volume text;
begin
  if strpos(save_sql, 'material_id, per_bbl_qty, stage') = 0 or strpos(save_sql, '(line->>''per_bbl_qty'')::numeric,') = 0 then
    raise exception 'recipe ingredient insert did not match';
  end if;
  save_sql := replace(save_sql, 'material_id, per_bbl_qty, stage', 'material_id, per_bbl_qty, basis, stage');
  execute replace(save_sql, '(line->>''per_bbl_qty'')::numeric,', '(line->>''per_bbl_qty'')::numeric, line->''basis'',');

  -- Keep the existing round(..., 4) per line, before summing. Multiply before
  -- dividing, retaining enough decimal places to avoid a second rounding.
  foreach volume in array array['b.planned_bbl', 'r.initial_bbl'] loop
    if strpos(demand_sql, 'round(ri.per_bbl_qty * ' || volume || ', 4)') = 0 then
      raise exception 'recipe demand did not match for %', volume;
    end if;
    demand_sql := replace(demand_sql, 'ri.per_bbl_qty * ' || volume,
      format($expr$coalesce((ri.basis->>'qty')::numeric(30,18) * %s / (ri.basis->>'bbl')::numeric, ri.per_bbl_qty * %s)$expr$, volume, volume));
  end loop;
  execute 'create or replace view public.material_requirements with (security_invoker = true) as ' || demand_sql;
end $migration$;
