-- Keep the same-day guard after exact request replay, but point staff at the
-- saved receipt and its existing Admin-only correction eligibility.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.record_taproom_count(uuid,uuid,date,text,jsonb,uuid)'::regprocedure);
  v_old text := $old$  if p_counted_on <= (v_snapshot->'prior_count'->>'counted_on')::date then raise exception 'a count already exists on this date; count corrections are not yet available'; end if;$old$;
  v_new text := $new$  if p_counted_on <= (v_snapshot->'prior_count'->>'counted_on')::date then raise exception 'a count already exists on this date; open the saved count to review it. Admin can correct eligible counts.'; end if;$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'record_taproom_count duplicate guard did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;
