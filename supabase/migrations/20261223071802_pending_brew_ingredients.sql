-- Unknown use is different from a confirmed empty list. The original revision
-- keeps that fact; correct_brew_record appends a confirmed revision atomically.
alter table public.brew_records add column ingredients_pending boolean not null default false;
create index brew_records_pending_ingredients on public.brew_records(brewery_id,batch_id)
  where ingredients_pending;

create view private.pending_brew_turns with (security_invoker=true) as
  select r.brewery_id,r.batch_id,r.id,r.turn,r.brewed_on from public.brew_records r
  where r.ingredients_pending and not exists (select 1 from public.brew_records next where next.corrects_id=r.id);
revoke all on private.pending_brew_turns from public,anon,authenticated,service_role;

-- Keep a single RPC, including for older clients. The ordinary request hash
-- and handling of missing actuals are unchanged unless pending is explicit.
drop function public.record_brew_day(uuid,uuid,uuid,numeric,date,uuid,jsonb,jsonb,boolean);
create function public.record_brew_day(
  p_brewery uuid, p_batch uuid, p_vessel uuid, p_initial_bbl numeric, p_brewed_on date, p_request_id uuid,
  p_actuals jsonb default null, p_process jsonb default '{}', p_confirm_empty boolean default false,
  p_ingredients_pending boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_replay jsonb; v_batch public.batches; v_vessel public.vessels; v_occ public.vessel_occupancies;
  v_start timestamptz; v_tz text; v_payload jsonb; v_record public.brew_records;
  v_turn integer := 1; v_current_bbl numeric;
begin
  perform private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  v_payload := jsonb_build_object('brewery',p_brewery,'batch',p_batch,'vessel',p_vessel,'initial_bbl',p_initial_bbl,'brewed_on',p_brewed_on);
  if p_actuals is not null or p_process<>'{}'::jsonb or p_confirm_empty then
    v_payload := v_payload || jsonb_build_object('actuals',p_actuals,'process',p_process,'confirm_empty',p_confirm_empty);
  end if;
  if p_ingredients_pending then
    if p_actuals is not null or p_confirm_empty then
      raise exception 'Ingredients pending cannot be combined with actuals or confirmation of zero use.';
    end if;
    v_payload := v_payload || jsonb_build_object('ingredients_pending',true);
  end if;
  v_replay := private.claim_command_request(p_brewery,'record_brew_day',p_request_id,v_payload);
  if v_replay is not null then return v_replay; end if;

  perform private.assert_brew_process(p_process);
  if p_initial_bbl is null or p_initial_bbl<=0 or p_initial_bbl<>round(p_initial_bbl,3) or p_initial_bbl::text in ('NaN','Infinity','-Infinity') then raise exception 'knockout barrels must be positive with at most three decimals'; end if;
  perform private.lock_cellar_workflow(p_brewery);

  select * into v_vessel from public.vessels where id = p_vessel and brewery_id = p_brewery for update;
  if v_vessel.id is null then raise exception 'vessel not found'; end if;
  select * into v_batch from public.batches where id = p_batch and brewery_id = p_brewery for update;
  if v_batch.id is null then raise exception 'batch not found'; end if;
  if v_batch.cancelled_at is not null then raise exception 'batch is cancelled'; end if;
  if v_batch.closed_at is not null then raise exception 'batch is closed'; end if;
  if exists(select 1 from public.report_filings where brewery_id=p_brewery and filed_at is not null and period_end>=p_brewed_on) then raise exception 'a filed report already depends on this brew turn date'; end if;
  if v_batch.brewed_on is not null then
    if p_brewed_on < v_batch.brewed_on then raise exception 'brew turn cannot precede the first brew day'; end if;
    select * into v_occ from public.vessel_occupancies
      where brewery_id=p_brewery and batch_id=p_batch and vessel_id=p_vessel and ended_at is null for update;
    if v_occ.id is null then raise exception 'brew turn must use the batch existing open tank'; end if;
    if exists(select 1 from public.transfers where from_occupancy_id=v_occ.id or to_occupancy_id=v_occ.id) then raise exception 'a cellar transfer already depends on this batch'; end if;
    if exists(select 1 from public.packaging_runs where occupancy_id=v_occ.id and (started_at is not null or closed_at is not null)) then raise exception 'started packaging already depends on this batch'; end if;
    select bbl into v_current_bbl from public.occupancy_volumes where occupancy_id=v_occ.id;
    perform private.assert_vessel_fits(v_vessel,v_current_bbl+p_initial_bbl);
    update public.vessel_occupancies set initial_bbl=initial_bbl+p_initial_bbl where id=v_occ.id returning * into v_occ;
    select coalesce(max(turn),0)+1 into v_turn from public.brew_records where batch_id=p_batch;
  else
    -- A vessel emptied earlier on the same local day is available from that instant.
    select timezone into v_tz from public.breweries where id = p_brewery;
    select greatest(p_brewed_on::timestamp at time zone v_tz, max(o.ended_at)) into v_start
    from public.vessel_occupancies o
    where o.vessel_id = p_vessel
      and o.ended_at >= p_brewed_on::timestamp at time zone v_tz
      and o.ended_at < (p_brewed_on + 1)::timestamp at time zone v_tz;
    if exists (
      select 1 from public.vessel_occupancies o
      where o.vessel_id = p_vessel
        and tstzrange(o.started_at, o.ended_at) && tstzrange(v_start, null)
    ) then raise exception 'vessel % is occupied on %; empty it first', v_vessel.name, p_brewed_on; end if;

    update public.batches set brewed_on = p_brewed_on where id = p_batch returning * into v_batch;
    perform private.assert_vessel_fits(v_vessel, p_initial_bbl);
    insert into public.vessel_occupancies (brewery_id, vessel_id, batch_id, started_at, initial_bbl)
    values (p_brewery, p_vessel, p_batch, v_start, p_initial_bbl) returning * into v_occ;
  end if;
  insert into public.brew_records(brewery_id,batch_id,occupancy_id,recipe_version_id,brewed_on,initial_bbl,plan_snapshot,process,turn,created_by,ingredients_pending)
    values(p_brewery,p_batch,v_occ.id,v_batch.recipe_version_id,p_brewed_on,p_initial_bbl,private.brew_plan_snapshot(p_batch),p_process,v_turn,auth.uid(),p_ingredients_pending)
    returning * into v_record;
  if not p_ingredients_pending then
    perform private.append_brew_actuals(v_record.id,p_actuals,p_confirm_empty);
  end if;
  return private.complete_command_request(p_request_id,
    jsonb_build_object('batch',to_jsonb(v_batch),'occupancy',to_jsonb(v_occ),'record',to_jsonb(v_record)));
end $$;
revoke all on function public.record_brew_day(uuid,uuid,uuid,numeric,date,uuid,jsonb,jsonb,boolean,boolean) from public,anon,service_role;
grant execute on function public.record_brew_day(uuid,uuid,uuid,numeric,date,uuid,jsonb,jsonb,boolean,boolean) to authenticated;

-- A known turn or a later dry hop cannot price a batch with missing inputs.
-- As with an unpriced receipt, costs already frozen at close stay untouched.
create or replace function private.batch_material_cost(p_brewery uuid,p_batch uuid)
returns numeric language sql stable set search_path='' as $$
  select case when bool_and(cost.unit_cost_cents is not null)
    then sum(-movement.qty * cost.unit_cost_cents) end
  from public.batch_additions addition
  join public.material_movements movement on movement.id=addition.movement_id
    and movement.brewery_id=addition.brewery_id
  cross join lateral (
    select private.material_source_cost(movement.brewery_id,movement.material_id,movement.lot_id) as unit_cost_cents
  ) cost
  where addition.brewery_id=p_brewery and addition.batch_id=p_batch
    and not exists(select 1 from private.pending_brew_turns where brewery_id=p_brewery and batch_id=p_batch)
    and not exists(select 1 from public.material_movements reversal where reversal.compensates_id=movement.id);
$$;

-- Include outstanding turns in Today and Work, not the shared chat scan.
-- The batch link stays valid after transfer, tank reuse or completion.
create or replace function public.get_today_items(p_brewery uuid, p_now timestamptz default now())
returns setof private.today_candidates language sql stable security definer set search_path = '' as $$
  select c.* from (
    select * from private.today_candidates
      where reason in ('refused_return', 'refused_credit', 'ship_due') or reason = any (public.today_live_reasons())
    union all
    select r.brewery_id, 'ingredients_pending', 'brew_record', r.id::text, r.id::text,
      private.doc_no('B',b.batch_no), 'Turn ' || r.turn || ' · brewed ' || to_char(r.brewed_on,'Mon FMDD, YYYY'),
      null, '/batches/' || r.batch_id, array['admin','brewer']::text[], null, null, null
    from private.pending_brew_turns r join public.batches b on b.id=r.batch_id and b.brewery_id=r.brewery_id
  ) c
  join public.brewery_users bu on bu.brewery_id = c.brewery_id and bu.user_id = auth.uid()
  where c.brewery_id = p_brewery
    and private.request_scope_allows(p_brewery)
    and (c.reason = 'submitted_order' or c.due_at is null or c.due_at <= p_now)
    and ('admin' = any(bu.roles)
         or (bu.roles::text[] && c.recipient_roles and (c.assigned_user_id is null or c.assigned_user_id = auth.uid())))
  order by c.due_at nulls last, c.safe_label
$$;
