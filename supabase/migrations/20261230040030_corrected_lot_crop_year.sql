-- Correcting a mistyped lot code makes a new lot for the same hops. It carried
-- the received date but not the crop year, and nothing else can set it. Copy the
-- year from the lot being corrected. The one exception is a typo in the code's own
-- year (NL25- for NL26-): the recorded year came from that typo, so when both codes
-- carry a year and they differ, the new code's year is right. A lot that already
-- exists keeps its own.

-- The SQL twin of cropYearFromLotCode (lib/mgr/receive-po-view.ts), which starts the
-- receiving form's Crop year; null for a code that carries none. Both are tested on
-- tests/crop-year-cases.ts.
create function private.crop_year_from_lot_code(p_code text) returns smallint
language sql immutable strict set search_path = '' as $$
  select (2000 + substring(p_code from '^[A-Z]{2,3}([0-9]{2})-')::int)::smallint;
$$;
revoke all on function private.crop_year_from_lot_code(text) from public, anon, authenticated, service_role;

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
            (select case when private.crop_year_from_lot_code(v_code)<>private.crop_year_from_lot_code(corrected.lot_code)
                then private.crop_year_from_lot_code(v_code) else corrected.crop_year end
              from public.material_lots corrected where corrected.id=v_old.lot_id))$new$);
end $migration$;
