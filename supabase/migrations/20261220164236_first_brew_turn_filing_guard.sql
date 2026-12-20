-- #2205: first and additional turns can both change a filed period's beer in process.
-- Move the existing guard before the branch, under the cellar lock and after replay.
-- Replacing the body preserves the public signature, authorization and grants.
do $migration$
declare
  v_definition text := pg_get_functiondef('public.record_brew_day(uuid,uuid,uuid,numeric,date,uuid,jsonb,jsonb,boolean)'::regprocedure);
  v_old text := $old$    if exists(select 1 from public.report_filings where brewery_id=p_brewery and filed_at is not null and period_end>=p_brewed_on) then raise exception 'a filed report already depends on this brew turn date'; end if;
$old$;
  v_branch text := $old$  if v_batch.brewed_on is not null then$old$;
begin
  if strpos(v_definition, v_old) = 0 or strpos(v_definition, v_branch) = 0 then
    raise exception 'record_brew_day filing guard did not match the expected definition';
  end if;
  v_definition := replace(v_definition, v_old, '');
  execute replace(v_definition, v_branch, '  ' || ltrim(v_old) || v_branch);
end $migration$;
