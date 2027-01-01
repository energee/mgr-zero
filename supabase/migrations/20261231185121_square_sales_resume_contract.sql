-- Migrations reach production before the new app. Keep startsAt as the original
-- window so an older app safely restarts every group; only newer apps use resumeFrom.
do $migration$
declare
  v_target regprocedure;
  v_definition text;
  v_match text := '''startsAt'',coalesce(v_attempt.resume_from,v_attempt.starts_at)';
begin
  foreach v_target in array array[
    'public.begin_square_sales_sync(uuid,uuid)',
    'public.record_square_sales_page(uuid,uuid,uuid,uuid,bigint,text[],text,text,jsonb,jsonb)'
  ]::regprocedure[] loop
    v_definition := pg_get_functiondef(v_target);
    if (length(v_definition) - length(replace(v_definition, v_match, ''))) <> length(v_match) then
      raise exception '% did not match the expected resume window definition', v_target;
    end if;
    execute replace(v_definition, v_match,
      '''startsAt'',v_attempt.starts_at,''resumeFrom'',v_attempt.resume_from');
  end loop;
end $migration$;
