-- Validate beer quantities independently of returnable-shell custody. Historic
-- fractional shipments and balances may still be returned in full.
do $$
declare
  definition text := pg_get_functiondef('private.create_credit_memo_impl(uuid,jsonb,uuid,text)'::regprocedure);
  declaration text := 'v_original public.inventory_movements;';
  old_text text := $old$        if src.qty > -v_original.qty - (select coalesce(sum(qty),0) from public.inventory_movements where brewery_id = v_inv.brewery_id and source_movement_id = v_original.id and type = 'return_in') then raise exception 'return exceeds remaining shipped source quantity'; end if;$old$;
  new_text text := $new$        v_remaining := -v_original.qty - (select coalesce(sum(qty),0) from public.inventory_movements where brewery_id = v_inv.brewery_id and source_movement_id = v_original.id and type = 'return_in');
        if v_original.package_type = 'keg' and src.qty <> trunc(src.qty) and v_remaining = trunc(v_remaining) then
          raise exception 'return kegs in whole kegs';
        end if;
        if src.qty > v_remaining then raise exception 'return exceeds remaining shipped source quantity'; end if;$new$;
begin
  if position(declaration in definition) = 0 or position(old_text in definition) = 0 then
    raise exception 'whole-keg return validation did not match';
  end if;
  definition := replace(definition, declaration, declaration || ' v_remaining numeric;');
  execute replace(definition, old_text, new_text);
end $$;
