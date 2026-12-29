-- Correcting a mistyped lot code makes a new lot for the same hops. It carried
-- the received date but not the crop year, and nothing else can set it. Copy the
-- year from the lot being corrected. A lot that already exists keeps its own.
do $migration$
declare
  definition text := pg_get_functiondef('public.correct_purchase_receipt(uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
  new_lot text := $old$        insert into public.material_lots(brewery_id,material_id,lot_code,vendor_id,received_on,best_by)
          values(p_brewery,v_material_id,v_code,v_po.vendor_id,v_original.received_on,v_best_by)$old$;
begin
  if strpos(definition, new_lot) = 0 then
    raise exception 'correct_purchase_receipt crop year patch did not match';
  end if;
  execute replace(definition, new_lot, $new$        insert into public.material_lots(brewery_id,material_id,lot_code,vendor_id,received_on,best_by,crop_year)
          values(p_brewery,v_material_id,v_code,v_po.vendor_id,v_original.received_on,v_best_by,
            (select corrected.crop_year from public.material_lots corrected where corrected.id=v_old.lot_id))$new$);
end $migration$;
