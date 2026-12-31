-- The shortage-date view replaced the whole-bag and contract rules from
-- 20261229204931 and 20261229204932. Restore both without copying the view.
do $migration$
declare
  definition text := pg_get_viewdef('public.material_requirements'::regclass, true);
  planned text := 'sum(ri.per_bbl_qty * b.planned_bbl)';
  pending text := 'sum(ri.per_bbl_qty * r.initial_bbl)';
  any_left text := 'cb.qty_available > 0::numeric';
begin
  if strpos(definition, planned) = 0 or strpos(definition, pending) = 0 or strpos(definition, any_left) = 0 then
    raise exception 'material_requirements purchase unit patch did not match';
  end if;

  -- Round each recipe line to stock precision before accumulating dated demand.
  definition := replace(definition, planned, 'sum(round(ri.per_bbl_qty * b.planned_bbl, 4))');
  definition := replace(definition, pending, 'sum(round(ri.per_bbl_qty * r.initial_bbl, 4))');
  -- The draft can only buy whole units from a contract.
  definition := replace(definition, any_left, 'cb.qty_available >= 1::numeric');
  execute 'create or replace view public.material_requirements with (security_invoker = true) as ' || definition;
end $migration$;
