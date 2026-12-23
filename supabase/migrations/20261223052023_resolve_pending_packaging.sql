-- An empty keg sheet is not an inventory receipt. Either restore the mistaken
-- release (only before reuse) or account for the entire original balance.
create function public.resolve_pending_packaging(
  p_brewery uuid, p_occupancy uuid, p_on date, p_confirm_in_tank_bbl numeric,
  p_action text, p_reason text, p_request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid; replay jsonb; stay public.vessel_occupancies; available numeric;
  linked public.packaging_runs; adjustment uuid; vessel public.vessels;
begin
  actor := private.assert_staff(p_brewery, array['admin','brewer']::public.staff_role[]);
  replay := private.claim_command_request(p_brewery, 'resolve_pending_packaging', p_request_id,
    jsonb_build_object('brewery',p_brewery,'occupancy',p_occupancy,'on',p_on,
      'confirm_in_tank_bbl',p_confirm_in_tank_bbl,'action',p_action,'reason',p_reason));
  if replay is not null then return replay; end if;
  if p_action is null or p_action not in ('restore','loss') or nullif(trim(p_reason),'') is null then
    raise exception 'Choose whether to restore the tank or record a loss and enter a reason.';
  end if;
  perform private.lock_cellar_workflow(p_brewery);
  select * into stay from public.vessel_occupancies
    where brewery_id=p_brewery and id=p_occupancy for update;
  if stay.packaging_pending_on is null or stay.packaging_pending_on is distinct from p_on then
    raise exception 'This tank is not pending packaging for that date. Review the original stay.';
  end if;
  select bbl into available from public.occupancy_volumes where occupancy_id=p_occupancy;
  if available <= 0 or available is distinct from p_confirm_in_tank_bbl then
    raise exception 'The pending tank balance changed. Review the original stay.';
  end if;
  if exists (select 1 from public.report_filings where brewery_id=p_brewery
      and filed_at is not null and period_end >= p_on) then
    raise exception 'A filed report prevents resolving packaging for that date.';
  end if;
  if p_action='restore' then
    select * into vessel from public.vessels where id=stay.vessel_id for update;
    if not vessel.active then raise exception 'Cannot reopen a retired tank.'; end if;
    perform private.assert_vessel_fits(vessel,available);
    if exists (select 1 from public.vessel_occupancies where vessel_id=stay.vessel_id
        and id<>stay.id and started_at>=stay.ended_at) then
      raise exception 'This tank was reused. Its original stay cannot be reopened.';
    end if;
    update public.vessel_occupancies set packaging_pending_on=null, ended_at=null where id=stay.id;
  else
    -- Release reserved at most one unfinished run. Keep its original plan and
    -- any real start time, but never create a lot or movements for zero units.
    select * into linked from public.packaging_runs where brewery_id=p_brewery and occupancy_id=stay.id
      and closed_at is null and cancelled_at is null for update;
    if linked.id is not null then
      if linked.started_at is null then
        update public.packaging_runs set cancelled_at=now() where id=linked.id;
      else
        update public.packaging_run_outputs set qty_actual=0 where run_id=linked.id;
        update public.packaging_runs set closed_at=now(), bbl_drawn=0, late_physical_draw_bbl=0,
          note=concat_ws(E'\n',note,trim(p_reason)) where id=linked.id;
      end if;
    end if;
    insert into public.volume_adjustments
      (brewery_id,occupancy_id,bbl,reason,removal_class,at,occurred_on,note,created_by)
      values(p_brewery,stay.id,-available,'loss','loss',stay.ended_at,p_on,trim(p_reason),actor)
      returning id into adjustment;
    update public.vessel_occupancies set packaging_pending_on=null where id=stay.id;
  end if;
  return private.complete_command_request(p_request_id,jsonb_build_object(
    'occupancyId',stay.id,'batchId',stay.batch_id,'emptiedOn',p_on,'bbl',available,
    'action',p_action,'adjustmentId',adjustment,'reason',trim(p_reason),'actorId',actor));
end $$;
revoke all on function public.resolve_pending_packaging(uuid,uuid,date,numeric,text,text,uuid)
  from public,anon,service_role;
grant execute on function public.resolve_pending_packaging(uuid,uuid,date,numeric,text,text,uuid) to authenticated;

-- Only a pending stay can need a measurement increase. Keep the original
-- balance in source, and include the exact difference in the signed review.
-- Even a sub-millibarrel rounding difference must balance at ledger precision.
do $migration$
declare
  definition text := pg_get_functiondef('private.late_packaging_plan(uuid,uuid,uuid,uuid,jsonb,date)'::regprocedure);
  old_balance text := $old$  available := (source->>'availableBbl')::numeric;
  if added<=0 or added>available then raise exception 'Package volume must be positive and cannot exceed the available % bbl.',trim_scale(available); end if;
  balance := private.batch_volume_balance(p_brewery,batch);
  baseline := (balance->>'baselineBbl')::numeric;
  packaged := (balance->>'packagedBbl')::numeric;
  if baseline<=0 or (p_loss is null and added>(balance->>'residualBbl')::numeric) then$old$;
  new_balance text := $new$  available := (source->>'availableBbl')::numeric;
  if source->>'kind'='pending' and added>available then
    gain := added-available;
    available := added;
  end if;
  if added<=0 or added>available then raise exception 'Package volume must be positive and cannot exceed the available % bbl.',trim_scale(available); end if;
  balance := private.batch_volume_balance(p_brewery,batch);
  baseline := (balance->>'baselineBbl')::numeric + gain;
  packaged := (balance->>'packagedBbl')::numeric;
  if baseline<=0 or (p_loss is null and added>(balance->>'residualBbl')::numeric + gain) then$new$;
  review_field text := $field$'physicalDrawBbl',physical,$field$;
begin
  if strpos(definition,old_balance)=0 or strpos(definition,review_field)=0
     or strpos(definition,'line record; amount numeric;')=0 then
    raise exception 'unexpected late packaging review';
  end if;
  definition := replace(definition,'line record; amount numeric;', 'line record; amount numeric; gain numeric := 0;');
  definition := replace(definition,old_balance,new_balance);
  execute replace(definition,review_field,$field$'gainBbl',gain,'physicalDrawBbl',physical,$field$);
end $migration$;

-- Preserve the old request identity when no increase was acknowledged. Both
-- the adjustment and the extra stock roll back if any close check fails.
do $migration$
declare
  old_rpc regprocedure := 'public.record_late_packaging(uuid,uuid,uuid,uuid,jsonb,date,uuid,uuid,text,date,text,text,jsonb,numeric,uuid)'::regprocedure;
  definition text := pg_get_functiondef(old_rpc);
  claim_end text := $claim$'confirm_loss',p_confirm_loss_bbl));$claim$;
  pending_guard text := $guard$if source->>'kind'='pending' then$guard$;
begin
  if strpos(definition,claim_end)=0 or strpos(definition,pending_guard)=0 or strpos(definition,'p_request_id uuid)')=0 then
    raise exception 'unexpected late packaging command';
  end if;
  definition := replace(definition,'p_request_id uuid)','p_request_id uuid, p_confirm_gain_bbl numeric default null)');
  definition := replace(definition,claim_end,$claim$'confirm_loss',p_confirm_loss_bbl) ||
      case when p_confirm_gain_bbl is null then '{}'::jsonb else jsonb_build_object('confirm_gain',p_confirm_gain_bbl) end);$claim$);
  definition := replace(definition,pending_guard,$gain$if p_confirm_gain_bbl is distinct from nullif((review->>'gainBbl')::numeric,0) then
    raise exception 'Confirm the exact increase to the original tank balance before recording packaging.';
  end if;
  if p_confirm_gain_bbl is not null then
    -- Capacity is measured in thousandths. Don't reject a full tank of
    -- sixtels for rounding, but keep the full precision in the ledger.
    perform private.assert_vessel_fits(v,round(added,3))
      from public.vessels v join public.vessel_occupancies o on o.vessel_id=v.id
      where o.id=p_occupancy and o.brewery_id=p_brewery for update of v;
    insert into public.volume_adjustments(brewery_id,occupancy_id,bbl,reason,at,occurred_on,note,created_by)
      select p_brewery,id,p_confirm_gain_bbl,'measurement',ended_at,packaging_pending_on,trim(p_reason),actor
      from public.vessel_occupancies where id=p_occupancy and brewery_id=p_brewery;
  end if;
  $gain$ || pending_guard);
  execute format('drop function %s',old_rpc);
  execute definition;
end $migration$;
revoke all on function public.record_late_packaging(uuid,uuid,uuid,uuid,jsonb,date,uuid,uuid,text,date,text,text,jsonb,numeric,uuid,numeric)
  from public,anon,service_role;
grant execute on function public.record_late_packaging(uuid,uuid,uuid,uuid,jsonb,date,uuid,uuid,text,date,text,text,jsonb,numeric,uuid,numeric)
  to authenticated;
