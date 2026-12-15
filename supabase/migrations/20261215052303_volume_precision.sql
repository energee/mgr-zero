-- Check both the requested volumes and the volumes the ledger will store.
-- Patch only these guards, preserving workflow locks, historical checks,
-- authorization, grants, and raw request identity for idempotent replay.
do $migration$
declare
  v_definition text := pg_get_functiondef('private.cellar_transfer(uuid,uuid,uuid,uuid,numeric,numeric,uuid,date)'::regprocedure);
  v_old text := $old$  if p_volume_bbl + coalesce(p_loss_bbl, 0) > v_available + c_epsilon then
    raise exception 'only % bbl in that vessel; asked for %', v_available, p_volume_bbl + coalesce(p_loss_bbl, 0);
  end if;$old$;
  v_new text := $new$  if p_volume_bbl + coalesce(p_loss_bbl, 0) > v_available + c_epsilon then
    raise exception 'only % bbl in that vessel; asked for %', v_available, p_volume_bbl + coalesce(p_loss_bbl, 0);
  end if;
  -- Movement and loss round independently to three decimals. Their raw sum
  -- can fit while their stored sum overdraws the source by a whole tick.
  if round(p_volume_bbl, 3) + round(coalesce(p_loss_bbl, 0), 3) > v_available then
    raise exception 'only % bbl in that vessel; asked for % after rounding',
      v_available, round(p_volume_bbl, 3) + round(coalesce(p_loss_bbl, 0), 3);
  end if;$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'cellar_transfer volume guard did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;

do $migration$
declare
  v_definition text := pg_get_functiondef('public.close_packaging_run(uuid,uuid,numeric,jsonb,text,date,date,uuid,uuid,uuid,jsonb,text)'::regprocedure);
  v_old text := $old$  if p_bbl_drawn > coalesce(v_available, 0) + c_epsilon then$old$;
  v_new text := $new$  if p_bbl_drawn > coalesce(v_available, 0) + c_epsilon
    or v_drawn > coalesce(v_available, 0) then$new$;
begin
  if strpos(v_definition, v_old) = 0 then
    raise exception 'close_packaging_run volume guard did not match the expected definition';
  end if;
  execute replace(v_definition, v_old, v_new);
end $migration$;
