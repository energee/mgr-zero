-- Orders take whole units unless an Admin allows fractions in Settings (owner
-- decision 2026-12-21). Kegs are always whole. The customer portal already takes
-- whole units only.
alter table public.breweries add column fractional_order_quantities boolean not null default false;

create function public.set_fractional_order_quantities(p_brewery uuid, p_enabled boolean, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_replay jsonb;
begin
  perform private.assert_staff(p_brewery, array['admin']::public.staff_role[]);
  v_replay := private.claim_command_request(p_brewery, 'set_fractional_order_quantities', p_request_id,
    jsonb_build_object('brewery', p_brewery, 'enabled', p_enabled));
  if v_replay is not null then return v_replay; end if;
  update public.breweries set fractional_order_quantities = p_enabled where id = p_brewery;
  return private.complete_command_request(p_request_id, jsonb_build_object('enabled', p_enabled));
end $$;
revoke all on function public.set_fractional_order_quantities(uuid, boolean, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_fractional_order_quantities(uuid, boolean, uuid) to authenticated;

-- Refuses a fraction the brewery does not allow. p_known holds the quantities the
-- line already has: a fraction equal to one of them passes, so an order saved
-- before the setting was turned off can still be saved, adjusted, picked and shipped.
-- Another brewery's SKU is not looked up, so its name never reaches the message;
-- the line's foreign key then refuses it.
create function private.assert_whole_order_qty(p_brewery uuid, p_sku uuid, p_qty numeric, p_known numeric[]) returns void
language plpgsql set search_path = '' as $$
declare v_sku record;
begin
  if p_qty is null or p_qty = trunc(p_qty) or p_qty = any(p_known) then return; end if;
  select s.name, f.package_type = 'keg' as is_keg, b.fractional_order_quantities as allowed into v_sku
  from public.skus s
  join public.formats f on f.id = s.format_id and f.brewery_id = s.brewery_id
  join public.breweries b on b.id = s.brewery_id
  where s.id = p_sku and s.brewery_id = p_brewery;
  if v_sku.is_keg then raise exception '%: enter whole kegs.', v_sku.name; end if;
  if not v_sku.allowed then
    raise exception '%: enter whole units. An Admin can allow fractional quantities in Settings.', v_sku.name;
  end if;
end $$;
revoke all on function private.assert_whole_order_qty(uuid, uuid, numeric, numeric[]) from public, anon, authenticated, service_role;
-- Only service_role writes order_lines directly; everyone else goes through the definer commands.
grant execute on function private.assert_whole_order_qty(uuid, uuid, numeric, numeric[]) to service_role;

-- Every ordered and shipped quantity passes through here, whichever command
-- writes it. qty_picked is not checked here, because restoring staged beer
-- writes counts that were already accepted; record_pick checks it below.
create function private.check_order_line_whole() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Imported history is inserted as already shipped and keeps what was sold.
  if tg_op = 'INSERT' and exists (select 1 from public.orders where id = new.order_id and status = 'shipped') then
    return new;
  end if;
  -- An adjustment inserts over the existing line, so its quantity is read from
  -- the table rather than from OLD. A draft save and a reorder of refused beer
  -- have no line to read, so they pass their quantities in the setting (below).
  perform private.assert_whole_order_qty(new.brewery_id, new.sku_id, new.qty_ordered, array_append(
    (select array[qty_ordered, qty_picked] from public.order_lines where order_id = new.order_id and sku_id = new.sku_id),
    (nullif(current_setting('mgr.kept_order_quantities', true), '')::jsonb ->> new.sku_id::text)::numeric));
  perform private.assert_whole_order_qty(new.brewery_id, new.sku_id, new.qty_shipped, array[new.qty_picked]);
  return new;
end $$;
revoke all on function private.check_order_line_whole() from public, anon, authenticated, service_role;
create trigger order_lines_whole_qty before insert or update of qty_ordered, qty_shipped on public.order_lines
  for each row execute function private.check_order_line_whole();

do $$
declare
  definition text := pg_get_functiondef('private.record_pick_impl(uuid,jsonb)'::regprocedure);
  old_text text := $old$    update public.order_lines set qty_picked = pk.qty where id = pk.line_id and order_id = p_order;$old$;
  new_text text := $new$    perform private.assert_whole_order_qty(brewery_id, sku_id, pk.qty, array[qty_ordered, qty_picked])
      from public.order_lines where id = pk.line_id;
    update public.order_lines set qty_picked = pk.qty where id = pk.line_id and order_id = p_order;$new$;
begin
  if position(old_text in definition) = 0 then raise exception 'record_pick quantity patch did not match'; end if;
  execute replace(definition, old_text, new_text);
end $$;

-- mgr.kept_order_quantities maps each SKU to a quantity its new line may keep
-- even as a fraction. It is set only while the lines are inserted.
-- A reorder keeps exactly what was refused.
do $$
declare
  definition text := pg_get_functiondef('public.reorder_refused_delivery(uuid,uuid)'::regprocedure);
  old_text text := $old$  result := private.create_order_impl(o.brewery_id,o.kind,o.customer_id,o.ship_to_id,o.from_location_id,
    o.to_location_id,null,o.po_number,o.note,lines,o.pickup);$old$;
begin
  if position(old_text in definition) = 0 then raise exception 'reorder patch did not match'; end if;
  execute replace(definition, old_text, $new$  perform set_config('mgr.kept_order_quantities',
    (select jsonb_object_agg(sku_id, qty_refused)::text from public.order_lines where order_id = p_order and qty_refused > 0), true);
$new$ || old_text || $new$
  perform set_config('mgr.kept_order_quantities', '', true);$new$);
end $$;

-- A draft save replaces every line, and a line may keep the quantity it had.
do $$
declare
  definition text := pg_get_functiondef('public.update_draft_order(uuid,uuid,date,text,text,jsonb,uuid,boolean,uuid,uuid,boolean)'::regprocedure);
  old_text text := $old$  v_result := private.update_draft_order_impl(p_order,p_ship_to,p_requested,p_po,p_note,p_lines,p_pickup);$old$;
begin
  if position(old_text in definition) = 0 then raise exception 'draft save patch did not match'; end if;
  execute replace(definition, old_text, $new$  perform set_config('mgr.kept_order_quantities',
    (select jsonb_object_agg(sku_id, qty_ordered)::text from public.order_lines where order_id = p_order), true);
$new$ || old_text || $new$
  perform set_config('mgr.kept_order_quantities', '', true);$new$);
end $$;
