-- Plan editing must not replace packages added after a coworker starts the run.
-- Copied from 20261117160000_started_run_keeps_its_tank.sql with the pending
-- packaging guard added by 20261223044141_pending_packaging.sql preserved.
drop function public.update_packaging_run(uuid,uuid,uuid,jsonb,timestamptz,uuid);
create function public.update_packaging_run(
  p_brewery uuid, p_run uuid, p_occupancy uuid, p_outputs jsonb, p_started_at timestamptz, p_request_id uuid,
  p_require_unstarted boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb; v_run public.packaging_runs; v_payload jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer','warehouse']::public.staff_role[]);
  v_payload := jsonb_build_object('brewery', p_brewery, 'run', p_run, 'occupancy', p_occupancy,
    'outputs', p_outputs, 'started_at', p_started_at);
  -- Preserve replay keys for existing callers that do not request this guard.
  if p_require_unstarted then
    v_payload := v_payload || jsonb_build_object('require_unstarted', true);
  end if;
  v_replay := private.claim_command_request(p_brewery, 'update_packaging_run', p_request_id, v_payload);
  if v_replay is not null then return v_replay; end if;

  perform private.lock_cellar_workflow(p_brewery);
  perform private.assert_packaging_not_pending(p_brewery, p_run);

  select * into v_run from public.packaging_runs where id = p_run and brewery_id = p_brewery for update;
  if v_run.id is null then raise exception 'packaging run not found'; end if;
  if v_run.cancelled_at is not null then raise exception 'packaging run is cancelled'; end if;
  if v_run.closed_at is not null then raise exception 'packaging run is closed'; end if;
  if p_require_unstarted and v_run.started_at is not null then
    raise exception 'packaging run already started; reload before changing its plan';
  end if;
  -- Add package may still replace outputs on a started run without this guard.
  if v_run.started_at is not null
     and (p_started_at is not null or (p_occupancy is not null and p_occupancy is distinct from v_run.occupancy_id)) then
    raise exception 'packaging run already started; its tank and start time are fixed';
  end if;

  if p_occupancy is not null then
    perform private.assert_open_occupancy(p_brewery, p_occupancy);
    -- The brand trigger fires on this update and has the last word.
    update public.packaging_runs set occupancy_id = p_occupancy where id = p_run returning * into v_run;
  end if;

  if p_started_at is not null then
    if v_run.occupancy_id is null then
      raise exception 'pick the tank this run draws from before starting it';
    end if;
    perform private.assert_open_occupancy(p_brewery, v_run.occupancy_id);
    update public.packaging_runs set started_at = p_started_at where id = p_run returning * into v_run;
  end if;

  if p_outputs is not null then
    perform private.replace_packaging_run_outputs(p_brewery, p_run, v_run.brand_id, p_outputs);
  end if;

  return private.complete_command_request(p_request_id, to_jsonb(v_run));
end $$;

revoke all on function public.update_packaging_run(uuid,uuid,uuid,jsonb,timestamptz,uuid,boolean) from public,anon,service_role;
grant execute on function public.update_packaging_run(uuid,uuid,uuid,jsonb,timestamptz,uuid,boolean) to authenticated;
