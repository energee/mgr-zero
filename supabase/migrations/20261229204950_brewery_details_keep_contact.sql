-- Keep omitted details without changing the request replay or filing guards.
-- A blank sent by Settings still clears the field.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.update_brewery(uuid,text,text,text,text,integer,uuid)'::regprocedure);
  v_old text := $old$ttb_registry_no = p_ttb_registry_no,
    customer_phone = p_customer_phone$old$;
  v_new text := $new$ttb_registry_no = nullif(btrim(coalesce(p_ttb_registry_no, ttb_registry_no)), ''),
    customer_phone = nullif(btrim(coalesce(p_customer_phone, customer_phone)), '')$new$;
begin
  if array_length(string_to_array(v_definition, v_old), 1) <> 2 then
    raise exception 'Expected exactly one registry number and phone assignment in update_brewery';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;
