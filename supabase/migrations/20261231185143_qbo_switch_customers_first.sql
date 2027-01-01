-- #2928: switching companies clears customer links in purge_qbo_identity.
-- Lock those customers before the brewery and connection, not in the trigger
-- after the upsert, so neither checkout nor a new link can form a cycle.
do $migration$
declare
  v_target regprocedure := 'public.complete_qbo_oauth(uuid,uuid,text,text,text,text,timestamptz,integer,integer,integer,text[])'::regprocedure;
  v_definition text := pg_get_functiondef(v_target);
  v_brewery text := ' perform 1 from public.breweries where id=i.brewery_id for no key update;';
begin
  if strpos(v_definition, v_brewery) = 0 then
    raise exception 'complete_qbo_oauth brewery lock did not match the expected definition';
  end if;
  execute replace(v_definition, v_brewery, $new$ if exists (select 1 from public.qbo_connections
            where brewery_id=i.brewery_id and realm_id is distinct from p_realm_id) then
   perform 1 from public.customers where brewery_id=i.brewery_id order by id for no key update;
 end if;
$new$ || v_brewery);
end $migration$;
