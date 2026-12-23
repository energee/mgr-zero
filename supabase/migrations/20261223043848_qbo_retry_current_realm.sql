-- Preserve the installed tax replay and pending-attempt guards. The latest push
-- across companies still supplies the history link and forces a fresh provider key.
do $migration$
declare
  definition text := pg_get_functiondef('public.start_qbo_push(uuid,uuid,text,uuid,jsonb,boolean)'::regprocedure);
  previous text := 'v_previous public.qbo_pushes;';
  correction text := $old$if p_new_attempt_reason='corrected' and (v_previous.id is null or v_previous.status<>'push_failed') then$old$;
  ordinary text := $old$elsif p_new_attempt_reason is null and v_previous.status='push_failed' then$old$;
begin
  if strpos(definition, previous) = 0 or strpos(definition, correction) = 0 or strpos(definition, ordinary) = 0 then
    raise exception 'start_qbo_push rejection checks changed';
  end if;
  definition := replace(definition, previous, previous || ' v_rejected boolean;');
  -- Switching away and back also resets the invoice to pending.
  definition := replace(definition, correction, $new$v_rejected := v_previous.id is not null and v_previous.realm_id = v_conn.realm_id
    and v_previous.status = 'push_failed' and v_inv.qbo_sync_status = 'push_failed';
  if p_new_attempt_reason='corrected' and not v_rejected then$new$);
  execute replace(definition, ordinary, 'elsif p_new_attempt_reason is null and v_rejected then');
end $migration$;
