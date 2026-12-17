-- Explicitly deferred label use is stock accounting only. Receiving and correcting
-- receipts never rewrite a closed run's output quantities or lot costs.
alter table public.packaging_run_consumptions
  add column receipt_id uuid,
  add foreign key (receipt_id, brewery_id) references public.receipts(id, brewery_id);
create index packaging_run_consumptions_receipt_idx
  on public.packaging_run_consumptions(receipt_id) where receipt_id is not null;

-- The close freezes TOTAL cans, including any labels consumed from initial stock.
-- Loss is not use: discarding stock cannot settle a deferred run's requirement.
create function private.label_use_before_receipt(p_brewery uuid, p_material uuid, p_po uuid)
returns table(run_id uuid, qty numeric)
language sql stable set search_path = '' as $$
  select r.id, r.deferred_label_cans - coalesce(used.qty, 0)
  from public.packaging_runs r
  join public.brands b on b.id = r.brand_id and b.brewery_id = r.brewery_id
  left join lateral (
    select -sum(m.qty) as qty
    from public.packaging_run_consumptions c
    join public.material_movements m on m.id = c.movement_id and m.brewery_id = c.brewery_id
    left join public.material_movements original on original.id = m.compensates_id and original.brewery_id = m.brewery_id
    where c.run_id = r.id and c.brewery_id = p_brewery and m.material_id = p_material
      and (m.type in ('consumption', 'return_to_stock')
        or (m.type = 'adjustment' and original.type in ('consumption', 'return_to_stock')
          and exists (
            select 1 from public.packaging_run_consumptions source
            where source.run_id = r.id and source.brewery_id = p_brewery and source.movement_id = original.id
          )))
  ) used on true
  where r.brewery_id = p_brewery and b.label_material_id = p_material
    and p_po = any(r.deferred_label_po_ids) and r.deferred_label_cans > coalesce(used.qty, 0)
  order by r.closed_at, r.id
$$;
revoke all on function private.label_use_before_receipt(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Both the preview and the writer apply this PO's send-date boundary. An order
-- sent after a run closed must not silently supply that run, even for its beer.
create function public.get_label_use_before_receipt(p_brewery uuid, p_po uuid)
returns table(po_line_id uuid, run_id uuid, run_no bigint, qty numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.assert_staff_read(p_brewery, array['admin','warehouse']::public.staff_role[]);
  return query
    select l.id, use.run_id, r.run_no, use.qty
    from public.purchase_orders po
    join public.purchase_order_lines l on l.po_id = po.id and l.brewery_id = po.brewery_id
    cross join lateral private.label_use_before_receipt(p_brewery, l.material_id, p_po) use
    join public.packaging_runs r on r.id = use.run_id and r.brewery_id = po.brewery_id
    where po.id = p_po and po.brewery_id = p_brewery
      and po.status in ('sent','partially_received','received')
    order by l.seq, r.closed_at, r.id;
end $$;
revoke all on function public.get_label_use_before_receipt(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_label_use_before_receipt(uuid,uuid) to authenticated;

-- Caller holds the receipt material locks. Each line has its own received-stock
-- budget, so partial receipts and overlapping orders cannot consume twice.
create function private.record_receipt_label_use(p_brewery uuid, p_receipt uuid, p_actor uuid)
returns void language plpgsql set search_path = '' as $$
declare line record; use record; remaining numeric; taken numeric; movement uuid;
begin
  for line in
    select rl.id, rl.material_id, source.location_id, source.bin_id, source.lot_id,
      source.qty, source.unit_cost_cents, receipt.po_id
    from public.receipt_lines rl
    join public.brands label on label.label_material_id = rl.material_id and label.brewery_id = rl.brewery_id
    join public.receipts receipt on receipt.id = rl.receipt_id and receipt.brewery_id = rl.brewery_id
    join public.material_movements source on source.id = rl.movement_id and source.brewery_id = rl.brewery_id
    where rl.receipt_id = p_receipt and rl.brewery_id = p_brewery
    order by rl.seq
  loop
    remaining := line.qty;
    for use in
      select * from private.label_use_before_receipt(p_brewery, line.material_id, line.po_id)
    loop
      exit when remaining <= 0;
      taken := least(remaining, use.qty);
      insert into public.material_movements(brewery_id,material_id,location_id,bin_id,lot_id,qty,type,unit_cost_cents,created_by)
      values(p_brewery,line.material_id,line.location_id,line.bin_id,line.lot_id,-taken,'consumption',line.unit_cost_cents,p_actor)
      returning id into movement;
      insert into public.packaging_run_consumptions(brewery_id,run_id,movement_id,receipt_id)
      values(p_brewery,use.run_id,movement,p_receipt);
      remaining := remaining - taken;
    end loop;
    -- A correction's replacement receipt may also be covering other downstream
    -- use. Recheck after deferred consumption, not only before it.
    if exists (
      select 1 from public.material_movements m
      where m.brewery_id = p_brewery and m.material_id = line.material_id
        and m.location_id = line.location_id and m.bin_id = line.bin_id
        and m.lot_id is not distinct from line.lot_id
      having sum(m.qty) < 0
    ) then
      raise exception 'receipt label use would leave negative material stock';
    end if;
  end loop;
end $$;
revoke all on function private.record_receipt_label_use(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Restore only this revision's deferred consumption before the existing receipt
-- compensation checks stock. Replacement counts then settle outstanding use
-- again, oldest first. History and initial-stock consumption remain untouched.
create function private.reverse_receipt_label_use(p_brewery uuid, p_receipt uuid, p_actor uuid, p_reason text)
returns void language plpgsql set search_path = '' as $$
declare use record; movement uuid;
begin
  for use in
    select c.run_id, m.*
    from public.packaging_run_consumptions c
    join public.material_movements m on m.id = c.movement_id and m.brewery_id = c.brewery_id
    where c.receipt_id = p_receipt and c.brewery_id = p_brewery and m.type = 'consumption'
      and not exists (select 1 from public.material_movements reversal where reversal.compensates_id = m.id)
    order by m.id
  loop
    insert into public.material_movements(brewery_id,material_id,location_id,bin_id,lot_id,qty,type,unit_cost_cents,compensates_id,note,created_by)
    values(p_brewery,use.material_id,use.location_id,use.bin_id,use.lot_id,-use.qty,'adjustment',use.unit_cost_cents,use.id,p_reason,p_actor)
    returning id into movement;
    insert into public.packaging_run_consumptions(brewery_id,run_id,movement_id,receipt_id)
    values(p_brewery,use.run_id,movement,p_receipt);
  end loop;
end $$;
revoke all on function private.reverse_receipt_label_use(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;

-- Keep the existing validation, fractional-price handling, lot facts, guards,
-- request hashes and replay responses. Add hooks inside those transactions.
do $migration$
declare
  definition text := pg_get_functiondef('public.receive_purchase_order(uuid,uuid,uuid,uuid,date,jsonb,uuid)'::regprocedure);
  lock_anchor text := $anchor$  v_po := private.lock_purchase_order(p_brewery, p_po, array['sent','partially_received']::public.po_status[]);$anchor$;
  finish_anchor text := '  select * into v_po from public.purchase_orders where id = p_po;';
begin
  if strpos(definition,lock_anchor) = 0 or strpos(definition,finish_anchor) = 0 then
    raise exception 'receive_purchase_order label hooks did not match';
  end if;
  definition := replace(definition,lock_anchor,lock_anchor || $hook$
  -- Ordinary purchases keep their existing lock behavior. Only counted label
  -- lines can compete across POs for the same deferred packaging run.
  if exists (
    select 1 from jsonb_array_elements(p_lines) input
    join public.purchase_order_lines line on line.id = (input->>'po_line_id')::uuid and line.po_id = p_po and line.brewery_id = p_brewery
    join public.brands brand on brand.label_material_id = line.material_id and brand.brewery_id = line.brewery_id
    where (input->>'qty_counted')::numeric > 0
  ) then
    perform private.lock_tables_or_busy(array[
      'public.material_lots in share row exclusive mode',
      'public.material_movements in share row exclusive mode'
    ],'material stock is busy; reload and retry receiving');
  end if;$hook$);
  execute replace(definition,finish_anchor,
    '  perform private.record_receipt_label_use(p_brewery,v_receipt_id,v_actor);' || E'\n' || finish_anchor);
end $migration$;

do $migration$
declare
  definition text := pg_get_functiondef('public.correct_purchase_receipt(uuid,uuid,text,jsonb,uuid,uuid,uuid)'::regprocedure);
  reverse_anchor text := '  with recursive ancestors as (';
  finish_anchor text := '  v_status := private.po_receipt_status(v_po.id);';
begin
  if strpos(definition,reverse_anchor) = 0 or strpos(definition,finish_anchor) = 0 then
    raise exception 'correct_purchase_receipt label hooks did not match';
  end if;
  definition := replace(definition,reverse_anchor,
    '  perform private.reverse_receipt_label_use(p_brewery,p_receipt,v_actor,v_reason);' || E'\n' || reverse_anchor);
  execute replace(definition,finish_anchor,
    '  perform private.record_receipt_label_use(p_brewery,v_new_receipt,v_actor);' || E'\n' || finish_anchor);
end $migration$;
