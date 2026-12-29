-- Pricing writes belong to Admin and Pricing Manager. Keep each RPC's existing
-- validation, request ledger and grants; in particular CSV imports stay Admin-only.
do $migration$
declare
  target regprocedure;
  definition text;
  old_guard text := $old$private.assert_staff(p_brewery, array['admin','sales']::public.staff_role[])$old$;
  new_guard text := $new$private.assert_staff(p_brewery, array['admin','pricing_manager']::public.staff_role[])$new$;
begin
  foreach target in array array[
    'public.upsert_price_group(uuid,uuid,text,integer,integer,uuid)'::regprocedure,
    'public.delete_price_group(uuid,uuid,uuid)'::regprocedure,
    'public.set_channel_price(uuid,uuid,uuid,uuid,integer,uuid)'::regprocedure,
    'public.clear_channel_price(uuid,uuid,uuid,uuid,uuid)'::regprocedure,
    'public.set_price_group_barcode(uuid,uuid,uuid,text,uuid)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    if strpos(definition, old_guard) = 0 then
      raise exception 'pricing authorization guard did not match %', target;
    end if;
    execute replace(definition, old_guard, new_guard);
  end loop;
end $migration$;
