-- Keep receiving compatible with correction's one-line-per-PO-line contract.
-- Patch the current bodies so the crop-year preservation from #2019 stays intact.
do $migration$
declare
  definition text := pg_get_functiondef('public.receive_purchase_order(uuid,uuid,uuid,uuid,date,jsonb,uuid)'::regprocedure);
  line_guard text := $old$  if jsonb_array_length(p_lines) = 0 then raise exception 'a receipt needs at least one counted line'; end if;$old$;
  lot_upsert text := $old$      on conflict (material_id, lot_code) do update set best_by = coalesce(excluded.best_by, public.material_lots.best_by),
        crop_year = coalesce(public.material_lots.crop_year, excluded.crop_year)
      returning id into v_lot;$old$;
begin
  if strpos(definition, line_guard) = 0 or strpos(definition, lot_upsert) = 0 then
    raise exception 'receive_purchase_order integrity patch did not match';
  end if;
  definition := replace(definition, line_guard, line_guard || $new$
  if (select count(*) <> count(distinct (value->>'po_line_id')::uuid) from jsonb_array_elements(p_lines)) then
    raise exception 'a receipt must name each purchase order line exactly once';
  end if;$new$);
  definition := replace(definition, lot_upsert, $new$      on conflict (material_id, lot_code) do update set best_by = coalesce(public.material_lots.best_by, excluded.best_by),
        crop_year = coalesce(public.material_lots.crop_year, excluded.crop_year)
      where public.material_lots.best_by is null or excluded.best_by is null
        or public.material_lots.best_by = excluded.best_by
      returning id into v_lot;
      if v_lot is null then
        raise exception 'lot % has different best-by facts; use the matching lot or correct its original receipt', trim(l->>'lot_code');
      end if;$new$);
  execute definition;
end $migration$;

-- Tracking changes use the same stock locks as counts, so no lot balance can
-- arrive between checking the buckets and changing how future stock is posted.
do $migration$
declare
  definition text := pg_get_functiondef('public.upsert_material(uuid,uuid,text,public.material_category,public.uom,public.uom,numeric,boolean,uuid,numeric,boolean,numeric,numeric,uuid,text,numeric)'::regprocedure);
  material_guard text := $old$    if v_row.id is null then raise exception 'material not found'; end if;$old$;
  tracking_guard text := $old$    if not v_row.lot_tracked and p_lot_tracked$old$;
begin
  if strpos(definition, material_guard) = 0 or strpos(definition, tracking_guard) = 0 then
    raise exception 'upsert_material tracking patch did not match';
  end if;
  definition := replace(definition, material_guard, material_guard || $new$
    if p_lot_tracked is not null and v_row.lot_tracked is distinct from p_lot_tracked then
      perform private.lock_material_count();
    end if;$new$);
  definition := replace(definition, tracking_guard, $new$    if v_row.lot_tracked and not p_lot_tracked
       and exists (select 1 from public.material_movements
                   where brewery_id = p_brewery and material_id = p_material and lot_id is not null
                   group by bin_id, lot_id having sum(qty) <> 0) then
      raise exception 'material has lot stock: count every lot bucket to zero before turning off lot tracking';
    end if;
$new$ || tracking_guard);
  execute definition;
end $migration$;

-- Materials switched off before this guard can still hold lot stock. Refuse a
-- count that would subtract that stock from an empty unlotted bucket instead.
do $migration$
declare
  definition text := pg_get_functiondef('private.plan_material_count(uuid,uuid,uuid,jsonb)'::regprocedure);
  untracked_branch text := '    if delta <> 0 and not material.lot_tracked then';
begin
  if strpos(definition, untracked_branch) = 0 then
    raise exception 'plan_material_count tracking patch did not match';
  end if;
  definition := replace(definition, untracked_branch, untracked_branch || $new$
      if exists (select 1 from jsonb_to_recordset(lots) as l(qty numeric) where qty <> 0) then
        raise exception 'material has lot stock: turn on lot tracking before counting';
      end if;$new$);
  execute definition;
end $migration$;
