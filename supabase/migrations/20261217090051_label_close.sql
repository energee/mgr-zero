-- Only an explicit close without enough labels authorizes a later receipt
-- to record consumption. Freeze the can count, not a mutable stock balance.
alter table public.packaging_runs
  add column deferred_label_cans numeric,
  add column deferred_label_po_ids uuid[],
  add constraint deferred_label_close check (
    (deferred_label_cans is null and deferred_label_po_ids is null) or
    (deferred_label_cans is not null and deferred_label_cans > 0 and deferred_label_cans = trunc(deferred_label_cans)
      and closed_at is not null and deferred_label_po_ids is not null and cardinality(deferred_label_po_ids) > 0));

-- Both the preview and the locked close use the same label, source order,
-- delivery and demand. Non-label closes retain their existing BOM revision.
create function private.packaging_close_review(p_brewery uuid, p_run uuid, p_plan jsonb, p_revision text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  item jsonb; brand record; bins jsonb; stock numeric;
  deliveries jsonb; demand numeric; label jsonb;
begin
  select b.id, b.label_material_id, b.name, r.planned_on into brand
  from public.packaging_runs r join public.brands b on b.id = r.brand_id
  where r.brewery_id = p_brewery and r.id = p_run;
  select p into item from jsonb_array_elements(p_plan) p
    where (p->>'materialId')::uuid = brand.label_material_id;
  if item is null then return jsonb_build_object('revision', p_revision); end if;

  select coalesce(sum(s.qty), 0), jsonb_agg(jsonb_build_object(
    'location_id', s.location_id, 'bin_id', s.bin_id, 'lot_id', s.lot_id, 'qty', s.qty)
    order by s.qty desc, s.location_id, s.bin_id, s.lot_id)
  into stock, bins
  from public.material_lot_bin_on_hand s
  where s.brewery_id = p_brewery and s.material_id = brand.label_material_id
    and s.qty > 0 and (s.lot_id is not null) = (item->>'lotTracked')::boolean;

  -- ordered_on is only a date. Freeze the eligible orders so a draft sent
  -- later the same day cannot settle a run that closed before it was sent.
  select jsonb_agg(jsonb_build_object('id', po.id,
    'number', 'PO-' || lpad(po.po_no::text, greatest(4, length(po.po_no::text)), '0'))
    order by po.expected_on, po.po_no) into deliveries
  from public.purchase_orders po
  where po.brewery_id = p_brewery and po.status in ('sent','partially_received')
    and po.expected_on <= brand.planned_on and exists (
      select 1 from public.po_open_balances line where line.po_id = po.id
        and line.material_id = brand.label_material_id and line.qty_open > 0);

  -- No receipt to wait for and nothing to record: don't invent a source.
  if stock = 0 and deliveries is null then
    return jsonb_build_object('revision', p_revision, 'materialId', brand.label_material_id);
  end if;

  select case when bool_or(f.units_per_case is null) then null
    else coalesce(sum(ceil(o.qty_planned * bom.qty_per_unit)), 0) end into demand
  from public.packaging_runs r
  join public.packaging_run_outputs o on o.run_id = r.id
  join public.skus s on s.id = o.sku_id
  join public.formats f on f.id = s.format_id and f.package_type = 'can'
  left join public.sku_packaging_materials bom on bom.sku_id = s.id and bom.material_id = brand.label_material_id
  where r.brewery_id = p_brewery and r.brand_id = brand.id and r.id <> p_run
    and r.closed_at is null and r.cancelled_at is null and o.qty_planned > 0;

  label := jsonb_build_object('materialId', brand.label_material_id, 'name', brand.name,
    'bom', item->'bom', 'onHand', stock, 'otherRunQty', demand, 'openLabelPo', deliveries->0);
  return jsonb_build_object('materialId', brand.label_material_id, 'label', label, 'bins', bins, 'deliveries', deliveries,
    'revision', encode(extensions.digest(jsonb_build_array(p_revision, label, bins, deliveries)::text, 'sha256'), 'hex'));
end $$;
revoke all on function private.packaging_close_review(uuid,uuid,jsonb,text) from public, anon, authenticated, service_role;

-- Keep the source and lot lists used by material corrections. Open runs
-- present labels separately, never as another manually entered source.
create or replace function public.get_packaging_close_plan(p_brewery uuid,p_run uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare plan jsonb; outputs jsonb; sources jsonb; review jsonb; closed boolean;
begin
  perform private.assert_staff_read(p_brewery,array['admin','brewer','warehouse']::public.staff_role[]);
  select closed_at is not null into closed from public.packaging_runs where id=p_run and brewery_id=p_brewery;
  if not found then raise exception 'packaging run not found'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('sku_id',sku_id,'qty_planned',qty_planned) order by sku_id),'[]'::jsonb) into outputs from public.packaging_run_outputs where run_id=p_run;
  plan := public.get_packaging_material_plan(p_brewery,outputs);
  if not closed then
    review := private.packaging_close_review(p_brewery,p_run,plan->'planned',plan->>'revision');
    if review ? 'materialId' then
      plan := (review - 'bins' - 'materialId' - 'deliveries') || jsonb_build_object('planned',
        (select coalesce(jsonb_agg(p order by n),'[]'::jsonb) from jsonb_array_elements(plan->'planned') with ordinality a(p,n)
         where p->>'materialId' <> review->>'materialId'));
    end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('materialId',m.id,'materialName',m.name,'unit',m.base_uom,'lotTracked',m.lot_tracked,'locationId',s.location_id,'locationName',l.name,'binId',s.bin_id,'binName',b.name,'lotId',s.lot_id,'lotCode',ml.lot_code,'qty',s.qty)
    order by m.name,ml.best_by nulls last,ml.received_on nulls last,ml.created_at,l.name,b.name),'[]'::jsonb) into sources
  from public.material_lot_bin_on_hand s join public.materials m on m.id=s.material_id
  join public.locations l on l.id=s.location_id join public.bins b on b.id=s.bin_id
  left join public.material_lots ml on ml.id=s.lot_id
  where s.brewery_id=p_brewery and s.qty>0 and m.lot_tracked=(s.lot_id is not null);
  return plan||jsonb_build_object('sources',sources,
    'materials',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'unit',base_uom,'lotTracked',lot_tracked) order by name),'[]'::jsonb)
      from public.materials m where brewery_id=p_brewery and (closed or not exists(select 1 from public.brands b where b.label_material_id=m.id))),
    'lots',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'materialId',material_id,'code',lot_code) order by best_by nulls last,received_on,created_at),'[]'::jsonb) from public.material_lots where brewery_id=p_brewery));
end $$;

-- Preserve the installed draw, history, costing and replay guards. Extend the
-- close RPC rather than exposing an overload that bypasses label review.
do $migration$
declare
  definition text := pg_get_functiondef('public.close_packaging_run(uuid,uuid,numeric,jsonb,text,date,date,uuid,uuid,uuid,jsonb,text)'::regprocedure);
  signature text := 'p_plan_revision text DEFAULT NULL::text)';
  claim text := $old$  v_replay := private.claim_command_request(p_brewery,'close_packaging_run',p_request_id,v_hash);$old$;
  revision text := $old$  if p_plan_revision is distinct from encode(extensions.digest(v_plan::text,'sha256'),'hex') then raise exception 'Packaging material plan changed. Review it again.' using errcode='MG412'; end if;$old$;
  finish text := 'update public.packaging_runs set closed_at = now(), bbl_drawn = v_drawn';
begin
  if strpos(definition,signature)=0 or strpos(definition,claim)=0 or strpos(definition,revision)=0
    or strpos(definition,finish)=0 or strpos(definition,'v_plan jsonb;')=0 then
    raise exception 'unexpected close_packaging_run definition';
  end if;
  definition := replace(definition,signature,'p_plan_revision text DEFAULT NULL::text, p_label jsonb DEFAULT NULL::jsonb)');
  definition := replace(definition,'v_plan jsonb;', 'v_plan jsonb; v_deferred numeric; v_label_pos uuid[];');
  definition := replace(definition,claim,$new$  if p_label is not null then v_hash := v_hash || jsonb_build_object('label',p_label); end if;
$new$ || claim);
  definition := replace(definition,revision,$new$  declare
    review jsonb; label jsonb; cans numeric; stock numeric; remaining numeric; source jsonb;
    used numeric; leftover numeric; choice text := p_label->>'choice';
  begin
    review := private.packaging_close_review(p_brewery,p_run,v_plan,encode(extensions.digest(v_plan::text,'sha256'),'hex'));
    if p_plan_revision is distinct from review->>'revision' then
      raise exception 'Packaging material plan changed. Review it again.' using errcode='MG412';
    end if;
    if exists(select 1 from jsonb_array_elements(p_actuals) a join public.brands b
      on b.label_material_id=(a->>'material_id')::uuid where b.brewery_id=p_brewery) then
      raise exception 'label quantities are calculated from the cans packaged';
    end if;
    label := review->'label';
    stock := coalesce((label->>'onHand')::numeric,0);
    if review ? 'materialId' and stock = 0 then
      select coalesce(jsonb_agg(p order by n),'[]'::jsonb) into v_plan
      from jsonb_array_elements(v_plan) with ordinality a(p,n) where p->>'materialId' <> review->>'materialId';
    end if;
    if label is not null then
      select coalesce(sum(ceil(round((o->>'qty_actual')::numeric,2) * (b->>'qtyPerUnit')::numeric)),0) into cans
      from jsonb_array_elements(label->'bom') b join jsonb_array_elements(p_outputs) o
        on (o->>'sku_id')::uuid=(b->>'skuId')::uuid;
      if cans > stock and label->'openLabelPo' <> 'null'::jsonb then
        if p_label->'defer' is distinct from 'true'::jsonb then
          raise exception 'receive % or confirm closing without recording all labels',label#>>'{openLabelPo,number}';
        end if;
        v_deferred := cans;
        select array_agg((po->>'id')::uuid) into v_label_pos from jsonb_array_elements(review->'deliveries') po;
      end if;
      if stock > 0 then
        if choice is null or choice not in ('keep','discard') then raise exception 'choose Keep or Discard for the leftover labels'; end if;
        if choice='discard' and stock>cans and (label->>'otherRunQty')::numeric is distinct from 0
          and p_label->'confirmDiscard' is distinct from 'true'::jsonb then
          raise exception 'confirm discarding labels needed by other runs';
        end if;
        remaining := cans;
        for source in select * from jsonb_array_elements(review->'bins') loop
          used := least(remaining,(source->>'qty')::numeric);
          remaining := remaining - used;
          leftover := (source->>'qty')::numeric - used;
          p_actuals := p_actuals || jsonb_build_object('material_id',label->'materialId',
            'location_id',source->'location_id','bin_id',source->'bin_id','lot_id',source->'lot_id',
            'used',used,'loss',case when choice='discard' then leftover else 0 end,
            'unused',case when choice='keep' then leftover else 0 end);
        end loop;
      end if;
    end if;
  end;$new$);
  definition := replace(definition,finish,finish || ', deferred_label_cans = v_deferred, deferred_label_po_ids = v_label_pos');
  drop function public.close_packaging_run(uuid,uuid,numeric,jsonb,text,date,date,uuid,uuid,uuid,jsonb,text);
  execute definition;
end $migration$;
revoke all on function public.close_packaging_run(uuid,uuid,numeric,jsonb,text,date,date,uuid,uuid,uuid,jsonb,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.close_packaging_run(uuid,uuid,numeric,jsonb,text,date,date,uuid,uuid,uuid,jsonb,text,jsonb) to authenticated;
