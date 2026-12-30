-- A recipe line is stored per barrel at six decimals, so 2 bags of 55 lb in
-- 30 bbl came back as 110.00001 lb and Planning ordered a third bag. Round each
-- line to four decimals, the precision stock is kept in and what brew day asks
-- for (batchQty in lib/mgr/pack-qty.ts). From 100 bbl up, the six-decimal amount
-- can still come back 0.0001 or more too high, here and on brew day alike.
-- This edits the live view instead of restating it, so any newer change to
-- material_requirements is kept.
do $migration$
declare
  definition text := pg_get_viewdef('public.material_requirements'::regclass, true);
  planned text := 'sum(ri.per_bbl_qty * b.planned_bbl)';
  pending text := 'sum(ri.per_bbl_qty * r.initial_bbl)';
begin
  if strpos(definition, planned) = 0 or strpos(definition, pending) = 0 then
    raise exception 'material_requirements rounding patch did not match';
  end if;
  definition := replace(definition, planned, 'sum(round(ri.per_bbl_qty * b.planned_bbl, 4))');
  definition := replace(definition, pending, 'sum(round(ri.per_bbl_qty * r.initial_bbl, 4))');
  execute 'create or replace view public.material_requirements with (security_invoker = true) as ' || definition;
end $migration$;
