-- An additional lot can include units already counted in a previous tank draw.
-- Retain the run's gross draw for its own output check. Only new liquid leaves
-- the original stay, at ledger precision (notably a sixtel is 0.16666667 bbl).
alter table public.packaging_runs add column late_physical_draw_bbl numeric(15,8)
  check (late_physical_draw_bbl >= 0 and late_physical_draw_bbl <= bbl_drawn + 0.0005);

create or replace view public.occupancy_volumes with (security_invoker=true) as
  select o.id as occupancy_id, o.brewery_id, o.vessel_id, o.batch_id, o.started_at, o.ended_at,
         o.initial_bbl
           + coalesce((select sum(bbl) from public.transfers t where t.to_occupancy_id = o.id), 0)
           - coalesce((select sum(bbl) from public.transfers t where t.from_occupancy_id = o.id), 0)
           + coalesce((select sum(bbl) from public.volume_adjustments a where a.occupancy_id = o.id and a.affects_occupancy), 0)
           - coalesce((select sum(coalesce(r.late_physical_draw_bbl,r.bbl_drawn)) from public.packaging_runs r
               where r.occupancy_id=o.id and r.closed_at is not null), 0) as bbl
  from public.vessel_occupancies o;

do $migration$
declare
  def text := pg_get_functiondef('private.occupancy_volume_at(uuid,uuid,date,timestamptz)'::regprocedure);
  guard text := 'if run.closed_at is null then raise exception ''only a closed packaging run can be corrected''; end if;';
begin
  if strpos(def,'sum(pr.bbl_drawn)')=0 then raise exception 'unexpected historical draw calculation'; end if;
  execute replace(def,'sum(pr.bbl_drawn)','sum(coalesce(pr.late_physical_draw_bbl,pr.bbl_drawn))');
  def := pg_get_functiondef('public.correct_packaging_run_outputs(uuid,uuid,uuid,text,numeric,jsonb,uuid,uuid,uuid)'::regprocedure);
  if strpos(def,guard)=0 then raise exception 'unexpected packaging output correction guard'; end if;
  execute replace(def,guard,guard || $check$
  if run.late_physical_draw_bbl is not null then
    raise exception 'late packaging is tied to a reconciled tank balance and cannot be replaced';
  end if;$check$);
end $migration$;

-- A prior draw can cover additional units only on its own tank stay and
-- packaging day. Sum the frozen output pointers, not today's SKU volumes.
create function private.unfilled_draw(p_occupancy uuid, p_on date)
returns numeric language sql stable set search_path='' as $$
  select greatest(0, sum(coalesce(r.late_physical_draw_bbl,r.bbl_drawn) - y.bbl_packaged))
    from public.packaging_runs r
    join public.packaging_run_yields y on y.run_id=r.id
    join public.lots l on l.packaging_run_id=r.id
    where r.occupancy_id=p_occupancy and (p_on is null or l.packaged_on=p_on);
$$;
revoke all on function private.unfilled_draw(uuid,date) from public,anon,authenticated,service_role;

-- The unfiltered list is the work queue, not the brewery's entire history.
-- On a batch, offer its completion loss separately from an explicitly selected
-- physical loss that actually emptied a source. Never pool transfer losses.
create function public.list_late_packaging_sources(p_brewery uuid, p_batch uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform private.assert_staff_read(p_brewery,array['admin','brewer']::public.staff_role[]);
  with stays as materialized (
    select o.id, o.batch_id, b.batch_no, b.closed_at, b.completion_adjustment_id,
      o.packaging_pending_on, o.ended_at, v.name vessel_name, ov.bbl,
      (o.started_at at time zone br.timezone)::date started_on,
      (o.ended_at at time zone br.timezone)::date ended_on,
      brand.id brand_id, brand.name brand_name, r.id run_id, r.run_no
    from public.vessel_occupancies o
    join public.breweries br on br.id=o.brewery_id
    join public.batches b on b.id=o.batch_id
    join public.vessels v on v.id=o.vessel_id
    join public.occupancy_volumes ov on ov.occupancy_id=o.id
    left join public.packaging_runs r on r.occupancy_id=o.id and r.closed_at is null and r.cancelled_at is null
    left join public.brands brand on brand.id=coalesce(b.intended_brand_id,r.brand_id)
    where o.brewery_id=p_brewery and o.ended_at is not null
      and case when p_batch is null then o.packaging_pending_on is not null else o.batch_id=p_batch end
  ), candidates as (
    select s.*, 'pending' kind, null::uuid loss_id, 0::numeric loss_bbl, s.bbl capacity
      from stays s where s.packaging_pending_on is not null
    union all
    select s.*, 'completion', s.completion_adjustment_id,
      case when s.completion_adjustment_id is null then
        (private.batch_volume_balance(p_brewery,s.batch_id)->>'residualBbl')::numeric
      else private.unallocated_packaging_loss(p_brewery,s.completion_adjustment_id) end,
      s.bbl + private.unfilled_draw(s.id,null)
      from stays s where s.closed_at is not null
    union all
    select s.*, 'transfer', a.id, private.unallocated_packaging_loss(p_brewery,a.id), -a.bbl
      from stays s join public.volume_adjustments a on a.occupancy_id=s.id
      where p_batch is not null and a.affects_occupancy and a.at=s.ended_at
        and a.bbl<0 and a.removal_class='loss' and a.reason='loss' and a.reclassification_id is null
        and s.packaging_pending_on is null and s.run_id is null
  ), eligible as (
    select *, case when kind='pending' then capacity else least(capacity,loss_bbl) end available
    from candidates
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'occupancyId',id,'batchId',batch_id,'batchNo',batch_no,'brandId',brand_id,'brandName',brand_name,
    'vesselName',vessel_name,'startedOn',started_on,'endedOn',ended_on,'kind',kind,
    'availableBbl',available,'lossId',loss_id,'lossBbl',loss_bbl,'runId',run_id,'runNo',run_no
  ) order by ended_at,vessel_name,id,kind,loss_id),'[]'::jsonb) into result from eligible where available>0;
  return result;
end $$;
revoke all on function public.list_late_packaging_sources(uuid,uuid) from public,anon,service_role;
grant execute on function public.list_late_packaging_sources(uuid,uuid) to authenticated;

-- Both preview paths need the same material bins, lots and BOM revision. Move
-- the existing query behind a private function accepting the reviewed outputs.
do $migration$
declare
  src text := (select prosrc from pg_proc where oid='public.get_packaging_close_plan(uuid,uuid)'::regprocedure);
  body text := substr(src,nullif(strpos(src,'plan := public.get_packaging_material_plan'),0));
begin
  if body is null then raise exception 'unexpected packaging close plan'; end if;
  execute format('create function private.packaging_close_plan(p_brewery uuid, outputs jsonb)
    returns jsonb language plpgsql stable set search_path='''' as %L',
    'declare plan jsonb; sources jsonb; begin ' || body);
end $migration$;
revoke all on function private.packaging_close_plan(uuid,jsonb) from public,anon,authenticated,service_role;
create or replace function public.get_packaging_close_plan(p_brewery uuid,p_run uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare outputs jsonb;
begin
  perform private.assert_staff_read(p_brewery,array['admin','brewer','warehouse']::public.staff_role[]);
  if not exists(select 1 from public.packaging_runs where id=p_run and brewery_id=p_brewery) then
    raise exception 'packaging run not found';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('sku_id',sku_id,'qty_planned',qty_planned) order by sku_id),'[]'::jsonb)
    into outputs from public.packaging_run_outputs where run_id=p_run;
  return private.packaging_close_plan(p_brewery,outputs);
end $$;

-- An ordinary close and an additional lot share the entire transactional close:
-- locks, sold units, labels, actuals, stock movements, lot, cost and history.
-- Extract the already-installed implementation after authentication and replay.
-- Only the private entry takes a checked late draw, never the public close RPC.
do $migration$
declare
  src text := (select prosrc from pg_proc where oid='public.close_packaging_run(uuid,uuid,numeric,jsonb,text,date,date,uuid,uuid,uuid,jsonb,text)'::regprocedure);
  post text := substr(src,nullif(strpos(src,'if p_bbl_drawn is null'),0));
  normal_guard text := 'if v_occupancy.ended_at is not null then';
  availability text := 'select bbl into v_available from public.occupancy_volumes where occupancy_id = v_occupancy.id;';
  finish text := 'return private.complete_command_request(p_request_id, to_jsonb(v_run));';
  cost text := 'v_cost_per_bbl * v_drawn / v_packaged';
  plan_start text := 'v_plan := public.packaging_material_plan(p_brewery,';
begin
  if post is null or strpos(post,normal_guard)=0 or strpos(post,availability)=0 or strpos(post,finish)=0
      or strpos(post,cost)=0 or strpos(post,plan_start)=0 or strpos(post,'closed_at = now(), bbl_drawn = v_drawn')=0 then
    raise exception 'unexpected packaging close body';
  end if;
  post := replace(post,normal_guard,'if v_occupancy.ended_at is not null and p_physical_draw is null then');
  post := replace(post,availability,'if p_physical_draw is null then ' || availability || '
    else v_available := greatest(v_drawn,p_bbl_drawn); end if;');
  post := replace(post,'closed_at = now(), bbl_drawn = v_drawn',
    'closed_at = now(), bbl_drawn = v_drawn, late_physical_draw_bbl = p_physical_draw');
  post := replace(post,cost,'v_cost_per_bbl * coalesce(p_physical_draw,v_drawn) / v_packaged');
  post := replace(post,finish,'return to_jsonb(v_run);');
  -- A linked plan retains its original quantities. Its late material review
  -- is for the actual counts, not the projected mix from before release.
  post := replace(post,plan_start,plan_start || 'coalesce(p_late_outputs,');
  post := replace(post,'from public.packaging_run_outputs where run_id=p_run));',
    'from public.packaging_run_outputs where run_id=p_run)));');
  execute format('create function private.finish_packaging_run(p_brewery uuid,p_run uuid,p_bbl_drawn numeric,
    p_outputs jsonb,p_lot_code text,p_packaged_on date,p_best_by date,p_location uuid,p_bin uuid,
    v_actor uuid,p_actuals jsonb,p_plan_revision text,p_physical_draw numeric,p_late_outputs jsonb)
    returns jsonb language plpgsql set search_path='''' as %L',
    $declarations$declare
      v_plan jsonb; v_record uuid; v_run public.packaging_runs; v_lot uuid; v_available numeric;
      v_occupancy public.vessel_occupancies; v_line jsonb; v_sku uuid; v_qty numeric; v_format uuid;
      v_movement uuid; v_packaged numeric; v_balance jsonb; v_drawn numeric; v_cost_per_bbl numeric;
      c_epsilon constant numeric := 0.0005;
    begin $declarations$ || post);
end $migration$;
revoke all on function private.finish_packaging_run(uuid,uuid,numeric,jsonb,text,date,date,uuid,uuid,uuid,jsonb,text,numeric,jsonb)
  from public,anon,authenticated,service_role;

create or replace function public.close_packaging_run(p_brewery uuid,p_run uuid,p_bbl_drawn numeric,p_outputs jsonb,
  p_lot_code text,p_packaged_on date,p_best_by date,p_location uuid,p_bin uuid,p_request_id uuid,
  p_actuals jsonb default null,p_plan_revision text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid; payload jsonb; replay jsonb;
begin
  actor := private.assert_staff(p_brewery,array['admin','brewer','warehouse']::public.staff_role[]);
  payload := jsonb_build_object('brewery',p_brewery,'run',p_run,'bbl_drawn',p_bbl_drawn,
    'outputs',p_outputs,'lot_code',p_lot_code,'packaged_on',p_packaged_on,
    'best_by',p_best_by,'location',p_location,'bin',p_bin);
  if p_actuals is not null then
    payload := payload || jsonb_build_object('actuals',p_actuals,'plan_revision',p_plan_revision);
  end if;
  replay := private.claim_command_request(p_brewery,'close_packaging_run',p_request_id,payload);
  if replay is not null then return replay; end if;
  return private.complete_command_request(p_request_id,private.finish_packaging_run(
    p_brewery,p_run,p_bbl_drawn,p_outputs,p_lot_code,p_packaged_on,p_best_by,p_location,p_bin,
    actor,p_actuals,p_plan_revision,null,null));
end $$;

-- The same preview is rebuilt under the cellar and materials locks at save.
-- A different source, count, loss allocation, volume, date or BOM invalidates it.
create function private.late_packaging_plan(p_brewery uuid,p_occupancy uuid,p_loss uuid,p_brand uuid,
  p_outputs jsonb,p_packaged_on date)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  batch uuid; source jsonb; balance jsonb; plan jsonb; review jsonb; planned jsonb;
  baseline numeric; packaged numeric; added numeric := 0; available numeric; physical numeric;
  line record; amount numeric;
begin
  select o.batch_id into batch from public.vessel_occupancies o where o.id=p_occupancy and o.brewery_id=p_brewery;
  if batch is null then raise exception 'tank stay not found'; end if;
  select item into source from jsonb_array_elements(public.list_late_packaging_sources(p_brewery,batch)) item
    where (item->>'occupancyId')::uuid=p_occupancy and (item->>'lossId')::uuid is not distinct from p_loss;
  if source is null then raise exception 'No eligible packaging balance remains on this tank stay. Refresh and review.'; end if;
  if p_packaged_on is null or p_packaged_on not between (source->>'startedOn')::date and (source->>'endedOn')::date
     or (source->>'kind'='pending' and p_packaged_on<>(source->>'endedOn')::date) then
    raise exception 'Choose a packaging date within the original tank stay. Pending packaging uses the day the tank was emptied.';
  end if;
  if exists(select 1 from public.report_filings where brewery_id=p_brewery and filed_at is not null and period_end>=p_packaged_on) then
    raise exception 'A filed report prevents recording packaging for that date.';
  end if;
  if p_brand is null or coalesce((source->>'brandId')::uuid,p_brand)<>p_brand then
    raise exception 'Choose the original beer brand for this tank.';
  end if;
  perform private.assert_one_line_per_sku(p_outputs);
  for line in select i.sku_id,i.qty_actual,s.brand_id,f.package_type,v.bbl_per_unit
    from jsonb_to_recordset(p_outputs) i(sku_id uuid,qty_actual numeric)
    left join public.skus s on s.id=i.sku_id and s.brewery_id=p_brewery
    left join public.formats f on f.id=s.format_id
    left join public.format_volumes v on v.id=s.format_id
  loop
    if line.brand_id is distinct from p_brand or line.bbl_per_unit is null then
      raise exception 'Choose a package with a volume for this beer brand.';
    end if;
    if line.qty_actual is null or not (line.qty_actual>0 and line.qty_actual<=9999999999.99)
      or line.qty_actual<>round(line.qty_actual,2) then raise exception 'Enter positive package counts with at most two decimals.'; end if;
    if line.package_type='keg' and line.qty_actual<>trunc(line.qty_actual) then raise exception 'Enter a whole number of kegs.'; end if;
    if line.package_type='can' and exists(select 1 from public.brands b join public.breweries br on br.id=b.brewery_id
        where b.id=p_brand and b.label_material_id is null and br.label_vendor_id is not null) then
      raise exception 'Select Track labels on this beer before reviewing its first can run.';
    end if;
    added := added + round(line.qty_actual*line.bbl_per_unit,8);
  end loop;
  available := (source->>'availableBbl')::numeric;
  if added<=0 or added>available then raise exception 'Package volume must be positive and cannot exceed the available % bbl.',trim_scale(available); end if;
  balance := private.batch_volume_balance(p_brewery,batch);
  baseline := (balance->>'baselineBbl')::numeric;
  packaged := (balance->>'packagedBbl')::numeric;
  if baseline<=0 or (p_loss is null and added>(balance->>'residualBbl')::numeric) then
    raise exception 'The packages exceed the remaining batch volume.';
  end if;
  if source->>'kind'='completion' then
    select least(added,greatest(0,bbl)) into physical from public.occupancy_volumes where occupancy_id=p_occupancy;
    if added-physical>private.unfilled_draw(p_occupancy,p_packaged_on) then
      raise exception 'Not enough beer available on this day. Check the original draw and packaging date.';
    end if;
  elsif source->>'kind'='pending' then
    physical := available;
  else
    physical := added;
  end if;
  select jsonb_agg(jsonb_build_object('sku_id',e->>'sku_id','qty_planned',(e->>'qty_actual')::numeric(12,2)) order by e->>'sku_id')
    into planned from jsonb_array_elements(p_outputs) e;
  plan := public.packaging_material_plan(p_brewery,planned);
  amount := case when source->>'kind'='pending' then available else (source->>'lossBbl')::numeric end;
  review := jsonb_build_object('source',source,'baselineBbl',baseline,'packagedBbl',packaged,'addedBbl',added,
    'revisedLossBbl',amount-added,'revisedYieldPct',round((packaged+added)*100/baseline,4),
    'physicalDrawBbl',physical,'outputs',planned,'packagedOn',p_packaged_on,
    'revision',encode(extensions.digest(plan::text,'sha256'),'hex'));
  return review || jsonb_build_object('reviewKey',encode(extensions.digest(review::text,'sha256'),'hex'));
end $$;
revoke all on function private.late_packaging_plan(uuid,uuid,uuid,uuid,jsonb,date) from public,anon,authenticated,service_role;

create function public.get_late_packaging_plan(p_brewery uuid,p_occupancy uuid,p_loss uuid,p_brand uuid,
  p_outputs jsonb,p_packaged_on date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare review jsonb;
begin
  perform private.assert_staff_read(p_brewery,array['admin','brewer']::public.staff_role[]);
  review := private.late_packaging_plan(p_brewery,p_occupancy,p_loss,p_brand,p_outputs,p_packaged_on);
  return (review - 'outputs') || private.packaging_close_plan(p_brewery,review->'outputs');
end $$;
revoke all on function public.get_late_packaging_plan(uuid,uuid,uuid,uuid,jsonb,date) from public,anon,service_role;
grant execute on function public.get_late_packaging_plan(uuid,uuid,uuid,uuid,jsonb,date) to authenticated;

create function public.record_late_packaging(p_brewery uuid,p_occupancy uuid,p_loss uuid,p_brand uuid,
  p_outputs jsonb,p_packaged_on date,p_location uuid,p_bin uuid,p_lot_code text,p_best_by date,p_reason text,
  p_review_key text,p_actuals jsonb,p_confirm_loss_bbl numeric,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid; replay jsonb; review jsonb; source jsonb; run_id uuid; lot uuid;
  added numeric; physical numeric; drawn numeric;
begin
  actor := private.assert_staff(p_brewery,array['admin','brewer']::public.staff_role[]);
  replay := private.claim_command_request(p_brewery,'record_late_packaging',p_request_id,
    jsonb_build_object('occupancy',p_occupancy,'loss',p_loss,'brand',p_brand,'outputs',p_outputs,
      'on',p_packaged_on,'location',p_location,'bin',p_bin,'lot',p_lot_code,'best_by',p_best_by,
      'reason',p_reason,'review',p_review_key,'actuals',p_actuals,'confirm_loss',p_confirm_loss_bbl));
  if replay is not null then return replay; end if;
  if nullif(trim(p_reason),'') is null or nullif(trim(p_lot_code),'') is null then
    raise exception 'Enter a reason and a new lot code.';
  end if;
  perform private.lock_cellar_workflow(p_brewery);
  perform private.lock_packaging_materials();
  review := private.late_packaging_plan(p_brewery,p_occupancy,p_loss,p_brand,p_outputs,p_packaged_on);
  if p_review_key is distinct from review->>'reviewKey' then
    raise exception 'Packaging or loss changed. Review it again.' using errcode='MG412';
  end if;
  source := review->'source';
  added := (review->>'addedBbl')::numeric;
  physical := (review->>'physicalDrawBbl')::numeric;
  drawn := greatest(physical,added);
  if p_loss is not null and p_confirm_loss_bbl is distinct from (source->>'lossBbl')::numeric then
    raise exception 'Confirm the loss balance before reducing it.';
  end if;
  if source->>'kind'='pending' then
    update public.vessel_occupancies set packaging_pending_on=null where id=p_occupancy and brewery_id=p_brewery;
  end if;
  run_id := (source->>'runId')::uuid;
  if run_id is null then
    insert into public.packaging_runs(brewery_id,brand_id,occupancy_id,planned_on,started_at,created_by,note)
      values(p_brewery,p_brand,p_occupancy,p_packaged_on,now(),actor,trim(p_reason)) returning id into run_id;
    perform private.replace_packaging_run_outputs(p_brewery,run_id,p_brand,review->'outputs');
  else
    update public.packaging_runs set started_at=coalesce(started_at,now()),note=concat_ws(E'\n',note,trim(p_reason))
      where id=run_id and brewery_id=p_brewery and brand_id=p_brand and occupancy_id=p_occupancy
        and closed_at is null and cancelled_at is null;
    if not found then raise exception 'The linked packaging run changed. Review it again.'; end if;
    insert into public.packaging_run_outputs(brewery_id,run_id,sku_id,qty_planned)
      select p_brewery,run_id,(e->>'sku_id')::uuid,0 from jsonb_array_elements(p_outputs) e
      on conflict on constraint packaging_run_outputs_run_id_sku_id_key do nothing;
  end if;
  if p_loss is not null then
    perform private.recover_packaging_loss(p_brewery,run_id,p_loss,added,actor);
  end if;
  perform private.finish_packaging_run(p_brewery,run_id,drawn,p_outputs,p_lot_code,p_packaged_on,
    p_best_by,p_location,p_bin,actor,p_actuals,review->>'revision',physical,review->'outputs');
  select id into strict lot from public.lots where packaging_run_id=run_id;
  if (select sum(bbl) from public.inventory_movements where lot_id=lot and type='production_in') is distinct from added then
    raise exception 'Package volume changed. Review it again.' using errcode='MG412';
  end if;
  return private.complete_command_request(p_request_id,jsonb_build_object(
    'batchId',source->'batchId','runId',run_id,'lotId',lot,'addedBbl',added));
end $$;
revoke all on function public.record_late_packaging(uuid,uuid,uuid,uuid,jsonb,date,uuid,uuid,text,date,text,text,jsonb,numeric,uuid)
  from public,anon,service_role;
grant execute on function public.record_late_packaging(uuid,uuid,uuid,uuid,jsonb,date,uuid,uuid,text,date,text,text,jsonb,numeric,uuid)
  to authenticated;
